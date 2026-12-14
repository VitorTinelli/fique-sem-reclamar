import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { initialHash } from '../lib/auth.mjs';

const participants = JSON.parse(readFileSync('data/participants.json', 'utf8'));

const accounts = participants.map(({ name, email }, index) => {
  const password = randomBytes(18).toString('base64url');
  return { id: index + 1, name, email, password };
});
mkdirSync('data', { recursive: true });
writeFileSync('data/acessos-vercel.txt',
  accounts.map(({ email, password }) => email + '\t' + password).join('\n') + '\n', { flag: 'wx' });

const rows = accounts.map(({ password, ...account }) => ({
  ...account,
  groupId: 1,
  passwordHash: initialHash(password),
  mustChangePassword: 1,
}));
const hex = Buffer.from(JSON.stringify(rows)).toString('hex');
const groupName = Buffer.from(process.env.GROUP_NAME || 'Principal').toString('hex');
const schema = 'fique_sem_reclamar';
const columns = 'id, name, email, "groupId", "passwordHash", "mustChangePassword"';
process.stdout.write(`BEGIN;
  INSERT INTO ${schema}.groups (id, name) VALUES (1, convert_from(decode('${groupName}', 'hex'), 'UTF8'));
  INSERT INTO ${schema}.users (${columns})
  SELECT ${columns} FROM jsonb_populate_recordset(NULL::${schema}.users,
    convert_from(decode('${hex}', 'hex'), 'UTF8')::jsonb);
  COMMIT;`);
