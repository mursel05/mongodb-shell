# mongodb-shell

A mongosh-style MongoDB shell in the browser, served at https://mongodb.mursal.dev.

- Next.js (App Router) + TypeScript, single Node process, in-memory sessions
- Commands are parsed with `mongodb-query-parser` (no `eval`), then mapped to driver calls
- SSRF guard: private/loopback/link-local/metadata addresses are blocked at URI validation and at DNS lookup
- URI option allowlist (no file-reading TLS options, no AWS/OIDC/GSSAPI auth, no proxies)
- Rate limits per IP, 15 s `maxTimeMS`, 20-doc batches, 1,000-doc `toArray`, 512 KB output cap, 15 min idle session timeout

## Env

| Variable | Purpose |
| --- | --- |
| `INTERNAL_HOSTS` | Comma-separated private hostnames that may be reached (e.g. a Northflank MongoDB addon) |

## Develop

```bash
npm install
npm run dev
npm test
```

## Deploy

`docker build -t mongodb-shell .` — listens on port 3000, health check at `/api/health`.
