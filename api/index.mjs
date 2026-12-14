import { createApp } from '../server.mjs';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('Configure DATABASE_URL para a Vercel.');

export default createApp({ databaseUrl, secureCookies: true }).handler;
