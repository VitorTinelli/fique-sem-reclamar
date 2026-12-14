import { createHash, randomBytes, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { HttpError } from './errors.mjs';

const deriveKey = promisify(scrypt);
const options = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const keyLength = 32;

// A inicialização é síncrona. O servidor só começa a escutar após concluir o cadastro.
export function initialHash(password) {
  const salt = randomBytes(16).toString('hex');
  const key = scryptSync(password, salt, keyLength, options);
  return salt + ':' + key.toString('hex');
}

export async function passwordHash(password) {
  const salt = randomBytes(16).toString('hex');
  const key = await deriveKey(password, salt, keyLength, options);
  return salt + ':' + key.toString('hex');
}

export async function matches(password, hash) {
  const [salt, expected] = hash.split(':');
  const key = await deriveKey(password, salt, keyLength, options);
  return timingSafeEqual(key, Buffer.from(expected, 'hex'));
}

export function sessionHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

export const sessionSeconds = 7 * 24 * 60 * 60;

export function createLoginLimit(now) {
  const attempts = new Map();
  const windowMs = 15 * 60 * 1000;
  let nextCleanup = 0;

  return (ip, email) => {
    const time = now();
    if (time >= nextCleanup) {
      for (const [id, entry] of attempts) {
        if (entry.until <= time) attempts.delete(id);
      }
      nextCleanup = time + 60_000;
    }

    function bucketFor(id, limit) {
      let bucket = attempts.get(id);
      if (!bucket || bucket.until <= time) {
        bucket = { count: 0, until: time + windowMs };
        attempts.set(id, bucket);
      }
      if (bucket.count >= limit) {
        throw new HttpError(429, 'Muitas tentativas. Tente entrar novamente em 15 minutos.');
      }
      return bucket;
    }

    // Reservar antes do scrypt também conta as tentativas simultâneas.
    const buckets = [bucketFor(ip, 50), bucketFor(ip + '/' + email, 8)];
    for (const bucket of buckets) bucket.count++;
    return () => {
      for (const bucket of buckets) bucket.count--;
    };
  };
}
