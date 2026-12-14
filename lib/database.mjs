import { Pool, types } from 'pg';

const identifiers = /\b(groupId|passwordHash|mustChangePassword|startedAt|tokenHash|userId|expiresAt|durationMs|actorId|targetId|bestMs)\b/g;
const tables = /\b(FROM|JOIN|INTO|UPDATE) (users|groups|complaints|sessions|suggestions)\b/gi;

export function sqliteDatabase(db) {
  function query(sql, ...params) {
    const statement = db.prepare(sql);
    if (statement.columns().length) return { rows: statement.all(...params) };
    return { rowCount: Number(statement.run(...params).changes) };
  }

  let tail = Promise.resolve();
  function enqueue(work) {
    const result = tail.then(work);
    tail = result.catch(() => {});
    return result;
  }

  return {
    query: (sql, ...params) => enqueue(() => query(sql, ...params)),
    transaction: work => enqueue(async () => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await work({ query });
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }),
    close: () => db.close(),
  };
}

export function postgresDatabase(connectionString) {
  const pool = new Pool({
    connectionString,
    ssl: process.env.DATABASE_SSL_CA ? { ca: process.env.DATABASE_SSL_CA, rejectUnauthorized: true } : undefined,
    max: 3,
    connectionTimeoutMillis: 5000,
    types: {
      getTypeParser(oid, format) {
        return oid === 20 && format !== 'binary' ? Number : types.getTypeParser(oid, format);
      },
    },
  });
  pool.on('error', error => console.error('Conexão PostgreSQL:', error.code ?? error.name));

  function connection(client) {
    return {
      query(sql, ...params) {
        let index = 0;
        const translated = sql.replace(tables, '$1 fique_sem_reclamar.$2')
          .replace(identifiers, '"$1"').replace(/\?/g, () => '$' + ++index);
        return client.query(translated, params);
      },
    };
  }

  return {
    ...connection(pool),
    async transaction(work, readOnly = false) {
      const client = await pool.connect();
      try {
        await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
        // Serializa as alterações concorrentes executadas por instâncias distintas.
        if (!readOnly) await client.query('SELECT pg_advisory_xact_lock(1725080182)');
        const result = await work(connection(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
