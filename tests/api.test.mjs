import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createApp } from '../server.mjs';

const initialPassword = 'Temporaria-de-teste-42!';
const newPassword = 'Nova-senha-de-teste-7!';
const ana = 'ana@example.test';
const pedro = 'pedro@example.test';
const day = 24 * 60 * 60 * 1000;
const start = Date.UTC(2026, 11, 14, 12);

async function app(options = {}) {
  let time = start;
  const { server, close } = createApp({
    participantsPath: new URL('./participants.json', import.meta.url),
    dbPath: ':memory:', initialPassword, now: () => time, ...options,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;

  function client(cookie = '') {
    async function request(path, data, status = 200, userId) {
      const headers = { origin, cookie, 'Content-Type': 'application/json' };
      if (userId !== undefined) headers['X-User-Id'] = String(userId);
      const response = await fetch(origin + '/api/' + path, {
        method: data === undefined ? 'GET' : 'POST',
        headers,
        body: JSON.stringify(data),
      });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) {
        assert.match(setCookie, /HttpOnly/i);
        assert.match(setCookie, /SameSite=(Lax|Strict)/i);
        cookie = setCookie.split(';')[0];
      }
      const result = await response.json();
      assert.equal(response.status, status, path + ' ' + (result.error ?? ''));
      if (response.status >= 400) assert.ok(result.error);
      return result;
    }
    return {
      request,
      duplicate: () => client(cookie),
      dashboard: () => request('dashboard'),
      login: (email, password = initialPassword, status) =>
        request('login', { email, password }, status),
      async activate(email) {
        const { user } = await this.login(email);
        assert.equal(user.mustChangePassword, true);
        const changed = await request('password', { newPassword });
        assert.equal(changed.user.mustChangePassword, false);
        return changed.user.id;
      },
    };
  }

  return {
    client,
    advance(ms) { time += ms; },
    async [Symbol.asyncDispose]() {
      await new Promise(resolve => server.close(resolve));
      await close();
    },
  };
}

test('o primeiro acesso exige nova senha antes de ler ou alterar os relógios', async () => {
  await using site = await app();
  const user = site.client();
  assert.equal((await user.request('session')).user, null);
  await user.request('dashboard', undefined, 401);
  await user.login(ana, 'Incorreta', 401);
  const { user: pending } = await user.login(ana);
  assert.equal(pending.mustChangePassword, true);
  assert.equal(pending.email, ana);
  await user.request('dashboard', undefined, 403);
  await user.request('start', { mode: 'individual' }, 403);
  await user.request('complaints', { mode: 'individual', expectedStartedAt: start }, 403);
  for (const password of ['curta', initialPassword, 'a'.repeat(129)]) {
    await user.request('password', { newPassword: password }, 400);
  }
  assert.equal((await user.request('session')).user.mustChangePassword, true);
  const temporarySession = user.duplicate();
  site.advance(1000);
  await user.duplicate().request('password', { newPassword }, 401, pending.id + 1);
  await user.request('password', { newPassword }, 200, pending.id);
  await temporarySession.request('dashboard', undefined, 401);
  assert.equal((await user.request('session')).user.mustChangePassword, false);
  const dashboard = await user.dashboard();
  assert.equal(dashboard.userId, pending.id);
  assert.equal(dashboard.individual.startedAt, null);
  assert.ok(dashboard.group.members.every(m => m.startedAt === null));
  await user.request('password', { newPassword: 'Outra-senha-77!' }, 403);

  const previousSession = user.duplicate();
  await user.duplicate().request('logout', {}, 401, pending.id + 1);
  assert.equal((await user.request('session')).user.id, pending.id);
  await user.request('logout', {});
  assert.equal((await previousSession.request('session')).user, null);
  await previousSession.request('dashboard', undefined, 401);
  await user.login(ana, initialPassword, 401);
  const login = await user.request('login', { email: ana, password: newPassword }, 200, pending.id + 1);
  assert.equal(login.user.mustChangePassword, false);
  assert.equal((await user.dashboard()).individual.startedAt, null);
});

test('o relógio é compartilhado e só o destinatário pode confirmar uma indicação', async () => {
  await using site = await app();
  const a = site.client();
  const b = site.client();
  const observer = site.client();
  const [anaId, pedroId] = await Promise.all([
    a.activate(ana), b.activate(pedro), observer.activate('bruno@example.test'),
  ]);
  const member = (dashboard, id) => dashboard.group.members.find(m => m.id === id);
  const active = await b.request('start', { mode: 'group' });
  assert.equal(active.individual.startedAt, start);
  assert.equal(member(active, pedroId).startedAt, start);
  await b.request('start', { mode: 'individual' }, 409);
  await a.request('start', { mode: 'individual', targetId: pedroId }, 403);

  site.advance(day);
  const own = { mode: 'individual', expectedStartedAt: start };
  await b.request('complaints', { ...own, description: 'x'.repeat(501) }, 400);
  await a.request('complaints', { ...own, targetId: pedroId }, 403);
  const reset = await b.request('complaints', { ...own, visibility: 'public', description: 'Motivo individual.' });
  assert.equal(reset.individual.startedAt, reset.now);
  assert.equal(member(reset, pedroId).startedAt, reset.now);
  assert.equal(member(reset, pedroId).count, 1);
  assert.equal(reset.individual.history[0].description, 'Motivo individual.');
  assert.deepEqual((await a.dashboard()).group.history, []);
  assert.deepEqual((await a.dashboard()).individual.history, []);
  await b.request('complaints', own, 409);

  const indication = { mode: 'group', targetId: pedroId, expectedStartedAt: reset.now,
    description: 'Motivo da indicação.', visibility: 'private' };
  await a.request('complaints', { ...indication, targetId: 999 }, 403);
  await a.request('complaints', { ...indication, visibility: 'unknown' }, 400);
  const proposed = await a.request('complaints', indication);
  assert.equal(member(proposed, pedroId).startedAt, reset.now);
  assert.equal(member(proposed, pedroId).count, 1);
  assert.deepEqual(proposed.group.history, []);
  assert.deepEqual(proposed.suggestions, []);
  assert.deepEqual((await observer.dashboard()).suggestions, []);
  const pending = await b.dashboard();
  assert.equal(pending.suggestions.length, 1);
  assert.equal(pending.suggestions[0].description, 'Motivo da indicação.');
  const id = pending.suggestions[0].id;
  await a.request('suggestions/decision', { id, decision: 'accept' }, 409);
  await observer.request('suggestions/decision', { id, decision: 'reject' }, 409);

  site.advance(5000);
  const accepted = await b.request('suggestions/decision', { id, decision: 'accept' });
  assert.equal(accepted.individual.startedAt, reset.now);
  assert.equal(member(accepted, pedroId).startedAt, reset.now);
  assert.equal(accepted.individual.count, 2);
  assert.equal(accepted.individual.history[0].durationMs, 0);
  assert.deepEqual(accepted.suggestions, []);
  assert.equal((await a.dashboard()).group.history[0].description, 'Motivo da indicação.');
  assert.deepEqual((await observer.dashboard()).group.history, [{ at: reset.now }]);
  await b.request('suggestions/decision', { id, decision: 'accept' }, 409);

  const publicIndication = { ...indication, expectedStartedAt: accepted.individual.startedAt, visibility: 'public' };
  await a.request('complaints', publicIndication);
  const toReject = (await b.dashboard()).suggestions[0].id;
  const rejected = await b.request('suggestions/decision', { id: toReject, decision: 'reject' });
  assert.deepEqual(rejected.individual, accepted.individual);
  assert.deepEqual(rejected.group, accepted.group);
  assert.deepEqual(rejected.suggestions, []);

  const self = await b.request('complaints', publicIndication);
  assert.equal(self.individual.count, 2);
  assert.equal(self.suggestions[0].author, 'Pedro Lima');
  site.advance(1000);
  await b.request('suggestions/decision', { id: self.suggestions[0].id, decision: 'accept' });
  const visible = (await observer.dashboard()).group.history[0];
  assert.equal(visible.description, 'Motivo da indicação.');
  assert.equal(visible.actorId, pedroId);
  assert.equal((await a.dashboard()).userId, anaId);
});

test('reiniciar o servidor preserva senha, registros e progresso sem repetir a carga inicial', async () => {
  using folder = mkdtempDisposableSync(join(tmpdir(), 'sem-reclamar-test-'));
  const dbPath = join(folder.path, 'test.sqlite');
  let saved;
  let pending;
  {
    await using site = await app({ dbPath });
    const user = site.client();
    await user.activate(pedro);
    site.advance(30_000);
    const active = await user.request('start', { mode: 'individual' });
    assert.equal(active.individual.startedAt, start + 30_000);
    site.advance(60_000);
    saved = await user.request('complaints', {
      mode: 'individual', expectedStartedAt: active.individual.startedAt, description: 'Reclamei do trânsito.',
    });
    assert.equal(saved.individual.bestMs, 60_000);
    const proposed = await user.request('complaints', {
      mode: 'group', targetId: saved.userId, expectedStartedAt: saved.individual.startedAt,
      description: 'Indicação pendente.',
    });
    pending = proposed.suggestions;
  }
  {
    const legacy = new DatabaseSync(dbPath);
    try {
      legacy.prepare('UPDATE users SET individualStart = ?, groupStart = ? WHERE id = ?')
        .run(start, saved.individual.startedAt, saved.userId);
      legacy.exec('ALTER TABLE users DROP COLUMN startedAt');
    } finally {
      legacy.close();
    }
  }
  await using restarted = await app({ dbPath, initialPassword: undefined });
  restarted.advance(day);
  const user = restarted.client();
  await user.login(pedro, newPassword);
  const current = await user.dashboard();
  assert.deepEqual(current.individual, saved.individual);
  assert.deepEqual(current.group, saved.group);
  assert.deepEqual(current.suggestions, pending);
});

test('reclamações retroativas dividem os intervalos e preservam a reclamação mais recente', async () => {
  await using site = await app();
  const user = site.client();
  const id = await user.activate(pedro);
  await user.request('start', { mode: 'individual' });
  site.advance(60_000);
  const first = await user.request('complaints', { mode: 'individual', expectedStartedAt: start });
  site.advance(60_000);
  const body = { mode: 'individual', expectedStartedAt: first.now };
  await user.request('complaints', { ...body, at: start - 1 }, 400);
  await user.request('complaints', { ...body, at: start + 120_001 }, 400);
  const retro = await user.request('complaints', { ...body, at: start + 20_000 });
  assert.equal(retro.individual.startedAt, first.now);
  assert.deepEqual(retro.individual.history.map(c => c.durationMs), [40_000, 20_000]);
  await user.request('complaints', { mode: 'group', targetId: id, expectedStartedAt: first.now, at: start + 90_000 });
  const pending = (await user.dashboard()).suggestions[0];
  site.advance(30_000);
  const accepted = await user.request('suggestions/decision', { id: pending.id, decision: 'accept' });
  assert.equal(accepted.individual.startedAt, start + 90_000);
  assert.equal(accepted.now - accepted.individual.startedAt, 60_000);
  assert.deepEqual(accepted.individual.history.map(c => c.durationMs), [30_000, 40_000, 20_000]);
  assert.equal(accepted.individual.bestMs, 40_000);
});
