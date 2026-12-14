import { existsSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, join, relative } from 'node:path';
import { createLoginLimit, sessionSeconds } from './lib/auth.mjs';
import { HttpError } from './lib/errors.mjs';
import { openStore } from './lib/store.mjs';

const publicDir = join(import.meta.dirname, 'public');
const databaseFile = join(import.meta.dirname, 'data', 'challenge.sqlite');
const mimeTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml'], ['.webp', 'image/webp'], ['.png', 'image/png'],
  ['.jpeg', 'image/jpeg'], ['.jpg', 'image/jpeg'], ['.ico', 'image/x-icon'],
  ['.woff2', 'font/woff2'], ['.woff', 'font/woff'], ['.avif', 'image/avif'],
]);

async function servePublicFile(path, request, response) {
  const missing = new HttpError(404, 'Página não encontrada.');
  const file = path === '/' ? '/index.html' : path;
  const type = mimeTypes.get(extname(file).toLowerCase());
  if (!type || !/^\/(?:[a-z0-9_-][a-z0-9_.@-]*\/)*[a-z0-9_-][a-z0-9_.@-]*$/i.test(file)) {
    throw missing;
  }
  try {
    const resolved = await realpath(join(publicDir, file));
    const local = relative(publicDir, resolved);
    if (isAbsolute(local) || local.startsWith('..')) throw missing;
    const data = await readFile(resolved);
    response.writeHead(200, {
      'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'no-cache',
    });
    response.end(request.method === 'HEAD' ? undefined : data);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EISDIR'].includes(error.code)) throw missing;
    throw error;
  }
}

function send(response, data, status = 200) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(data));
}

function sessionCookie(token, secure) {
  const lifetime = token ? sessionSeconds : 0;
  return 'sem_reclamar=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + lifetime +
    (secure ? '; Secure' : '');
}

function checkOrigin({ headers }, secure) {
  const expected = (secure ? 'https://' : 'http://') + headers.host;
  if ((headers.origin !== undefined && headers.origin !== expected) ||
      (headers['sec-fetch-site'] && !['same-origin', 'none'].includes(headers['sec-fetch-site']))) {
    throw new HttpError(403, 'Origem não permitida.');
  }
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'Envie os dados em formato JSON.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 4096) {
      request.resume();
      throw new HttpError(413, 'Dados muito grandes.');
    }
    chunks.push(chunk);
  }
  const invalid = new HttpError(400, 'Dados inválidos.');
  let data;
  try {
    data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw invalid;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid;
  return data;
}

export function createApp({ dbPath = databaseFile, databaseUrl, initialPassword, participantsPath, now = Date.now, secureCookies = false } = {}) {
  const store = openStore({ dbPath, databaseUrl, initialPassword, participantsPath, now });
  const rateLimit = createLoginLimit(now);

  async function handle(request, response) {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'same-origin');
    response.setHeader('Content-Security-Policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
      "base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'");
    const url = new URL(request.url, 'http://localhost');
    const path = url.pathname === '/api/index' && url.searchParams.has('route')
      ? '/api/' + url.searchParams.get('route') : url.pathname;
    const method = request.method;
    if (!path.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'Método inválido.');
      return servePublicFile(path, request, response);
    }

    checkOrigin(request, secureCookies);
    const route = method + ' ' + path;
    const token = request.headers.cookie?.match(/(?:^|;\s*)sem_reclamar=([a-f0-9]{64})(?:;|$)/)?.[1];
    const body = method === 'POST' ? await readJson(request) : null;
    const user = await store.sessionUser(token);

    function signedIn(result) {
      response.setHeader('Set-Cookie', sessionCookie(result.token, secureCookies));
      send(response, { user: result.user });
    }

    if (route === 'GET /api/session') {
      return send(response, { user: user ? store.publicUser(user) : null });
    }
    if (route === 'POST /api/login') {
      if (typeof body.email !== 'string' || typeof body.password !== 'string' ||
          body.email.length > 254 || body.password.length > 128) {
        throw new HttpError(400, 'Informe o e-mail e a senha.');
      }
      const email = body.email.trim().toLowerCase();
      const ip = process.env.VERCEL === '1'
        ? request.headers['x-forwarded-for']?.split(',')[0]?.trim() : request.socket.remoteAddress;
      const success = rateLimit(ip, email);
      const result = await store.login(email, body.password, token);
      success();
      return signedIn(result);
    }

    const expectedUser = request.headers['x-user-id'];
    if (method === 'POST' && expectedUser !== undefined && (!user || expectedUser !== String(user.id))) {
      throw new HttpError(401, 'A sessão mudou. Entre novamente.');
    }
    if (route === 'POST /api/logout') {
      await store.logout(token);
      response.setHeader('Set-Cookie', sessionCookie('', secureCookies));
      return send(response, { ok: true });
    }
    if (!user) throw new HttpError(401, 'Entre novamente para continuar.');
    if (route === 'POST /api/password') {
      return signedIn(await store.changePassword(token, user, body.newPassword));
    }
    if (user.mustChangePassword) {
      throw new HttpError(403, 'Defina sua senha pessoal antes de iniciar o desafio.');
    }
    if (route === 'GET /api/dashboard') return send(response, await store.dashboard(user));
    if (route === 'POST /api/start') return send(response, await store.start(user, body));
    if (route === 'POST /api/complaints') return send(response, await store.register(user, body));
    if (route === 'POST /api/suggestions/decision') return send(response, await store.decideSuggestion(user, body));
    throw new HttpError(404, 'Recurso não encontrado.');
  }

  function handler(request, response) {
    return handle(request, response).catch((error) => {
      if (response.destroyed || response.headersSent) return;
      if (error instanceof HttpError) return send(response, { error: error.message }, error.status);
      console.error('Falha interna no servidor:', error.code || error.name);
      send(response, { error: 'Não foi possível concluir. Tente novamente.' }, 500);
    });
  }
  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, handler);
  return { server, handler, close: store.close };
}

if (import.meta.main) {
  const env = join(import.meta.dirname, '.env');
  if (existsSync(env)) process.loadEnvFile(env);
  const { server, close } = createApp({
    dbPath: process.env.DB_PATH || databaseFile,
    databaseUrl: process.env.DATABASE_URL,
    initialPassword: process.env.INITIAL_PASSWORD,
    secureCookies: process.env.SECURE_COOKIES === 'true',
  });
  const host = process.env.HOST || '127.0.0.1';
  server.listen(Number(process.env.PORT || 3000), host, () => {
    console.log('Um dia sem reclamar em http://' + host + ':' + server.address().port);
  });
  server.once('close', close);
  process.once('SIGINT', () => server.close());
  process.once('SIGTERM', () => server.close());
}
