# mongodb-shell

A mongosh-style MongoDB shell in the browser, served at https://mongodb.mursal.dev and always connected to one database (a Northflank MongoDB addon).

- Next.js (App Router) + TypeScript, deployed on Vercel
- The connection string lives only in the `MONGODB_URI` server env var; visitors cannot connect anywhere else
- Commands are parsed with `mongodb-query-parser` (no `eval`), then mapped to driver calls
- Stateless: current database and `it` paging state are kept by the client and sent with each command
- Same-origin check, per-IP rate limits (per instance), 15 s `maxTimeMS`, 20-doc batches, 1,000-doc `toArray`, 512 KB output cap

## Env

| Variable | Purpose |
| --- | --- |
| `MONGODB_URI` | Connection string of the database the shell is bound to |

## Develop

```bash
npm install
MONGODB_URI="mongodb+srv://..." npm run dev
npm test
```
