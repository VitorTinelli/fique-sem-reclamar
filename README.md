# Um dia sem reclamar

Desafio de passar 24 horas sem reclamar. Cada participante tem um relógio compartilhado entre as duas telas. Um registro individual reinicia o tempo e fica no histórico pessoal. No grupo, uma indicação só vira reclamação quando o destinatário aceita.

## Executar localmente

Requer Node.js 24 ou superior.

1. Rode `npm ci`.
2. Crie `data/participants.json` com uma lista de objetos no formato `[{"name":"Ana Silva","email":"ana@example.test"}]`.
3. Na primeira execução, defina `INITIAL_PASSWORD` no ambiente com uma senha provisória de 8 a 128 caracteres.
4. Rode `npm start` e abra [http://127.0.0.1:3000](http://127.0.0.1:3000).

O SQLite local fica em `data/challenge.sqlite`. Você pode configurar `DB_PATH`, `PORT`, `HOST` e `GROUP_NAME` pelo ambiente ou por um arquivo `.env`. O aplicativo exige a troca da senha provisória no primeiro acesso.

## Deploy

O [vercel.json](vercel.json) publica a interface e a API Node.js. Aplique [deploy/postgres.sql](deploy/postgres.sql) em um PostgreSQL persistente e configure `DATABASE_URL` no ambiente de produção. Se o provedor exigir uma CA própria, configure também `DATABASE_SSL_CA` com seu certificado PEM.

Para cadastrar as contas iniciais em um banco vazio, rode `node scripts/preparar-contas.mjs` com a lista privada de participantes. Execute o SQL gerado no banco. O script grava as senhas provisórias individuais em `data/acessos-vercel.txt`. Entregue somente a senha correspondente a cada titular.

## Testes

- `npm test` testa a API e a persistência.
- `npm run test:ui` testa o fluxo em duas sessões do Chrome. Use `CHROME_PATH` se o navegador estiver em um caminho personalizado.

## Fontes

As fontes [DM Sans](docs/DM-Sans-OFL.txt), [Fraunces](docs/Fraunces-OFL.txt) e [Inter](docs/Inter-OFL.txt) são distribuídas sob a SIL Open Font License.
