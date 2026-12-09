# mongodb-shell

A mongosh-style MongoDB shell in the browser, served at https://mongodb.mursal.dev.

- Next.js (App Router) + TypeScript, deployed on Vercel
- Stateless sessions: AES-256-GCM encrypted httpOnly cookie (URI, current db, `it` paging state); MongoClients cached per instance
- Commands are parsed with `mongodb-query-parser` (no `eval`), then mapped to driver calls
- SSRF guard: private/loopback/link-local/metadata addresses are blocked at URI validation and at DNS lookup
- URI option allowlist (no file-reading TLS options, no AWS/OIDC/GSSAPI auth, no proxies)
- Rate limits per IP (per instance), 15 s `maxTimeMS`, 20-doc batches, 1,000-doc `toArray`, 512 KB output cap, 6 h session lifetime

## Env

| Variable | Purpose |
| --- | --- |
| `SESSION_SECRET` | Required in production, 32+ random characters, encrypts the session cookie |
| `INTERNAL_HOSTS` | Comma-separated private hostnames that may be reached (e.g. a Northflank MongoDB addon) |

## Develop

```bash
npm install
npm run dev
npm test
```

## Deploy

`docker build -t mongodb-shell .` — listens on port 3000, health check at `/api/health`.
