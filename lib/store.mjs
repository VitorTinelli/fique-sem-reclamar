import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initialHash, matches, passwordHash, sessionHash, sessionSeconds } from './auth.mjs';
import { HttpError } from './errors.mjs';
import { postgresDatabase, sqliteDatabase } from './database.mjs';

function initialize(db, initialPassword, participantsPath) {
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS groups (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      groupId INTEGER NOT NULL REFERENCES groups(id),
      passwordHash TEXT NOT NULL,
      mustChangePassword INTEGER NOT NULL DEFAULT 1,
      individualStart INTEGER,
      groupStart INTEGER
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      tokenHash TEXT PRIMARY KEY,
      userId INTEGER NOT NULL REFERENCES users(id),
      expiresAt INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS complaints (
      id INTEGER PRIMARY KEY,
      at INTEGER NOT NULL,
      durationMs INTEGER NOT NULL CHECK (durationMs >= 0),
      actorId INTEGER NOT NULL REFERENCES users(id),
      targetId INTEGER NOT NULL REFERENCES users(id),
      groupId INTEGER REFERENCES groups(id),
      CHECK (groupId IS NOT NULL OR actorId = targetId)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS byTarget ON complaints(targetId, groupId, id DESC);
    CREATE INDEX IF NOT EXISTS byGroup ON complaints(groupId, id DESC);
    CREATE INDEX IF NOT EXISTS byExpiry ON sessions(expiresAt);
    CREATE TABLE IF NOT EXISTS suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      actorId INTEGER NOT NULL REFERENCES users(id),
      targetId INTEGER NOT NULL REFERENCES users(id),
      groupId INTEGER NOT NULL REFERENCES groups(id),
      description TEXT,
      visibility TEXT NOT NULL CHECK (visibility IN ('public', 'private'))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS suggestionsByTarget ON suggestions(targetId, groupId, id DESC);
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare("SELECT 1 FROM pragma_table_info('complaints') WHERE name = 'description'").get()) {
      db.exec('ALTER TABLE complaints ADD COLUMN description TEXT');
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('complaints') WHERE name = 'visibility'").get()) {
      db.exec("ALTER TABLE complaints ADD COLUMN visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private'))");
    }
    if (!db.prepare("SELECT 1 FROM pragma_table_info('users') WHERE name = 'startedAt'").get()) {
      db.exec(`
        ALTER TABLE users ADD COLUMN startedAt INTEGER;
        UPDATE users SET startedAt = COALESCE(MAX(individualStart, groupStart), individualStart, groupStart);
      `);
    }
    if (!db.prepare('SELECT 1 FROM users LIMIT 1').get()) {
      if (typeof initialPassword !== 'string' || initialPassword.trim().length < 8 || initialPassword.length > 128) {
        throw new Error('Defina INITIAL_PASSWORD com 8 a 128 caracteres antes de criar o banco.');
      }
      const add = db.prepare('INSERT INTO users (name, email, groupId, passwordHash) VALUES (?, ?, 1, ?)');
      db.prepare('INSERT INTO groups (id, name) VALUES (1, ?)').run(process.env.GROUP_NAME || 'Principal');
      const participants = JSON.parse(readFileSync(participantsPath, 'utf8'));
      for (const { name, email } of participants) {
        add.run(name, email, initialHash(initialPassword));
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function publicUser({ id, name, email, mustChangePassword }) {
  return { id, name, email, mustChangePassword: Boolean(mustChangePassword) };
}

function openLocal(dbPath, initialPassword, participantsPath) {
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const local = new DatabaseSync(dbPath);
  try {
    initialize(local, initialPassword, participantsPath);
    return sqliteDatabase(local);
  } catch (error) {
    local.close();
    throw error;
  }
}

export function openStore({ dbPath, initialPassword, now, databaseUrl, participantsPath = 'data/participants.json' }) {
  const db = databaseUrl ? postgresDatabase(databaseUrl) : openLocal(dbPath, initialPassword, participantsPath);

  async function first(connection, sql, ...params) {
    return (await connection.query(sql, ...params)).rows[0];
  }

  async function sessionUser(token, connection = db) {
    if (!token) return null;
    return await first(connection, `
      SELECT u.* FROM users u JOIN sessions s ON s.userId = u.id
      WHERE s.tokenHash = ? AND s.expiresAt > ?
    `, sessionHash(token), now()) ?? null;
  }

  function logout(token, connection = db) {
    if (token) return connection.query('DELETE FROM sessions WHERE tokenHash = ?', sessionHash(token));
  }

  async function startSession(user, connection) {
    const time = now();
    const token = randomBytes(32).toString('hex');
    await connection.query('DELETE FROM sessions WHERE expiresAt <= ?', time);
    await connection.query('INSERT INTO sessions (tokenHash, userId, expiresAt) VALUES (?, ?, ?)',
      sessionHash(token), user.id, time + sessionSeconds * 1000);
    return { user: publicUser(user), token };
  }

  async function login(email, password, previousToken) {
    const user = await first(db, 'SELECT * FROM users WHERE email = ?', email);
    // Também calcular o hash para endereços desconhecidos.
    const hash = user?.passwordHash ?? (await first(db, 'SELECT passwordHash FROM users LIMIT 1')).passwordHash;
    const valid = await matches(password, hash);
    const invalid = new HttpError(401, 'E-mail ou senha incorretos.');
    if (!valid || !user) throw invalid;
    return db.transaction(async tx => {
      const current = await first(tx, 'SELECT * FROM users WHERE id = ?', user.id);
      if (current?.passwordHash !== hash) throw invalid;
      await logout(previousToken, tx);
      return startSession(current, tx);
    });
  }

  async function changePassword(token, user, newPassword) {
    if (!user.mustChangePassword) {
      throw new HttpError(403, 'Você já definiu sua senha pessoal.');
    }
    if (typeof newPassword !== 'string' || newPassword.trim().length < 8 || newPassword.length > 128) {
      throw new HttpError(400, 'A nova senha deve ter de 8 a 128 caracteres.');
    }
    if (await matches(newPassword, user.passwordHash)) {
      throw new HttpError(400, 'Escolha uma senha diferente da senha inicial.');
    }
    const hash = await passwordHash(newPassword);
    return db.transaction(async tx => {
      const current = await sessionUser(token, tx);
      if (!current?.mustChangePassword || current.passwordHash !== user.passwordHash) {
        throw new HttpError(401, 'Sessão expirada. Entre novamente.');
      }
      await tx.query('UPDATE users SET passwordHash = ?, mustChangePassword = 0 WHERE id = ?', hash, user.id);
      await tx.query('DELETE FROM sessions WHERE userId = ?', user.id);
      return startSession({ ...current, mustChangePassword: false }, tx);
    });
  }

  async function dashboard(user, connection) {
    const individual = await first(connection, `
      SELECT u.startedAt, COUNT(c.id) AS count, COALESCE(MAX(c.durationMs), 0) AS bestMs
      FROM users u LEFT JOIN complaints c ON c.targetId = u.id
      WHERE u.id = ? GROUP BY u.id
    `, user.id);
    individual.history = (await connection.query(`
      SELECT at, durationMs, description FROM complaints WHERE targetId = ?
      ORDER BY at DESC, id DESC LIMIT 50
    `, user.id)).rows;
    const group = await first(connection, 'SELECT name FROM groups WHERE id = ?', user.groupId);
    group.members = (await connection.query(`
      SELECT u.id, u.name, u.startedAt, COUNT(c.id) AS count, COALESCE(MAX(c.durationMs), 0) AS bestMs
      FROM users u LEFT JOIN complaints c ON c.targetId = u.id
      WHERE u.groupId = ? GROUP BY u.id ORDER BY u.name
    `, user.groupId)).rows;
    group.history = (await connection.query(`
      SELECT at, durationMs, actorId, targetId, description, visibility FROM complaints WHERE groupId = ?
      ORDER BY at DESC, id DESC LIMIT 50
    `, user.groupId)).rows.map(({ visibility, ...entry }) => {
      if (visibility === 'private' && user.id !== entry.actorId && user.id !== entry.targetId) {
        return { at: entry.at };
      }
      return entry;
    });
    const suggestions = (await connection.query(`
      SELECT s.id, s.at, u.name AS author, s.description, s.visibility
      FROM suggestions s JOIN users u ON u.id = s.actorId
      WHERE s.targetId = ? AND s.groupId = ? ORDER BY s.id DESC
    `, user.id, user.groupId)).rows;
    return { userId: user.id, now: now(), individual, group, suggestions };
  }

  function start(user, { mode, targetId }) {
    if (mode !== 'group' && mode !== 'individual') {
      throw new HttpError(400, 'Escolha o modo individual ou em grupo.');
    }
    if (targetId !== undefined && targetId !== user.id) {
      throw new HttpError(403, 'Só é possível iniciar o seu próprio relógio.');
    }
    return db.transaction(async tx => {
      const update = await tx.query('UPDATE users SET startedAt = ? WHERE id = ? AND startedAt IS NULL', now(), user.id);
      if (update.rowCount !== 1) {
        throw new HttpError(409, 'Você já iniciou o desafio.');
      }
      return dashboard(user, tx);
    });
  }

  async function complaintTime(tx, targetId, startedAt, time) {
    const earliest = await first(tx, 'SELECT at, durationMs FROM complaints WHERE targetId = ? ORDER BY at, id LIMIT 1', targetId);
    const origin = earliest ? earliest.at - earliest.durationMs : startedAt;
    if (!Number.isSafeInteger(time) || time < origin || time > now()) {
      throw new HttpError(400, 'Informe uma data e horário entre o início do desafio e agora.');
    }
    return origin;
  }

  async function recordComplaint(tx, { actorId, targetId, groupId, description, visibility }, startedAt, time) {
    const origin = await complaintTime(tx, targetId, startedAt, time);
    const previous = await first(tx, 'SELECT at FROM complaints WHERE targetId = ? AND at <= ? ORDER BY at DESC, id DESC LIMIT 1', targetId, time);
    const next = await first(tx, 'SELECT id, at FROM complaints WHERE targetId = ? AND at > ? ORDER BY at, id LIMIT 1', targetId, time);
    await tx.query('INSERT INTO complaints (at, durationMs, actorId, targetId, groupId, description, visibility) VALUES (?, ?, ?, ?, ?, ?, ?)',
      time, time - (previous?.at ?? origin), actorId, targetId, groupId, description, visibility);
    if (next) {
      await tx.query('UPDATE complaints SET durationMs = ? WHERE id = ?', next.at - time, next.id);
    } else {
      await tx.query('UPDATE users SET startedAt = ? WHERE id = ?', time, targetId);
    }
  }

  function register(user, { mode, targetId, expectedStartedAt, description = '', visibility = 'private', at }) {
    const group = mode === 'group';
    if ((!group && mode !== 'individual') || (expectedStartedAt !== null && !Number.isSafeInteger(expectedStartedAt)) ||
        ((group || targetId !== undefined) && !Number.isSafeInteger(targetId))) {
      throw new HttpError(400, 'Confira o modo, a pessoa e o horário de início.');
    }
    if (!group && targetId !== undefined && targetId !== user.id) {
      throw new HttpError(403, 'O modo individual é privado.');
    }
    if (typeof description !== 'string' || description.length > 500) {
      throw new HttpError(400, 'A descrição deve ter até 500 caracteres.');
    }
    if (group && visibility !== 'public' && visibility !== 'private') {
      throw new HttpError(400, 'Escolha se a reclamação é pública ou privada.');
    }
    const id = group ? targetId : user.id;
    return db.transaction(async tx => {
      const target = await first(tx, 'SELECT startedAt FROM users WHERE id = ? AND groupId = ?', id, user.groupId);
      if (!target) throw new HttpError(403, 'Essa pessoa não faz parte do grupo.');
      const start = target.startedAt;
      if (start === null) throw new HttpError(409, 'Essa pessoa ainda não iniciou o desafio.');
      const time = at === undefined ? now() : at;
      if (start !== expectedStartedAt || (!group && at === undefined && time <= start)) {
        throw new HttpError(409, 'O relógio foi atualizado. Confira o tempo antes de registrar novamente.');
      }
      const reason = description.trim() || null;
      if (group) {
        await complaintTime(tx, id, start, time);
        await tx.query(`
          INSERT INTO suggestions (at, actorId, targetId, groupId, description, visibility)
          VALUES (?, ?, ?, ?, ?, ?)
        `, time, user.id, id, user.groupId, reason, visibility);
      } else {
        await recordComplaint(tx, { actorId: user.id, targetId: id, groupId: null, description: reason, visibility: 'private' },
          start, time);
      }
      return dashboard(user, tx);
    });
  }

  function decideSuggestion(user, { id, decision }) {
    if (!Number.isSafeInteger(id) || id < 1 || (decision !== 'accept' && decision !== 'reject')) {
      throw new HttpError(400, 'Escolha uma indicação e uma ação válida.');
    }
    return db.transaction(async tx => {
      const suggestion = await first(tx, `
        DELETE FROM suggestions WHERE id = ? AND targetId = ? AND groupId = ? RETURNING *
      `, id, user.id, user.groupId);
      if (!suggestion) throw new HttpError(409, 'Esta indicação não está disponível para você.');
      if (decision === 'accept') {
        const { startedAt } = await first(tx, 'SELECT startedAt FROM users WHERE id = ?', user.id);
        await recordComplaint(tx, suggestion, startedAt, suggestion.at);
      }
      return dashboard(user, tx);
    });
  }

  return { sessionUser, publicUser, login, logout, changePassword, start, register, decideSuggestion,
    dashboard: user => db.transaction(tx => dashboard(user, tx), true),
    close: () => db.close() };
}
