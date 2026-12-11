# Cove HTTP API Reference

Base URL:
- **Production**: `https://cove-netlify-bot.netlify.app`
- **Local dev**: `http://localhost:8971`

All JSON endpoints include `Cache-Control: no-store` and explicit `Content-Length`. Pass a stable session identifier via the `x-cove-session` header (`[a-zA-Z0-9_-]{8,80}`) for per-session rate limiting and Netlify account linking.

---

## Health, Status & Providers

### `GET /api/health`
Returns service uptime metadata and whether localhost agent access is permitted for the caller.

```bash
curl -s http://localhost:8971/api/health
```

```json
{
  "ok": true,
  "name": "Cove",
  "startedAt": "2026-12-09T20:40:00.000Z",
  "localAgentsOptedIn": false,
  "localAccessAllowed": false,
  "localAccessReasons": ["COVE_LOCAL_AGENTS is not enabled on the server."]
}
```

### `GET /api/status`
Returns active provider readiness, installed Netlify CLI version (localhost-only), and knowledge base freshness.

### `GET /api/providers`
Returns available cloud providers (`openrouter`, `openai`, `anthropic`, `google`, `xai`), local CLIs (localhost + `COVE_LOCAL_AGENTS=1` only), and Signal Bridge transport status.

---

## Grounded Chat & Conversation Analysis

### `POST /api/chat`
Sends a grounded Netlify question to the selected provider.

- **Streaming SSE**: Send `Accept: text/event-stream` (default for the web UI). Emits newline-delimited `data: {...}\n\n` JSON frames:
  - `{"type":"status","state":"thinking","provider":"openrouter","knowledgeAt":"..."}`
  - `{"type":"token","text":"..."}`
  - `{"type":"done","text":"<full reply>"}`
  - `{"type":"error","error":"...","status":502}`
- **Buffered JSON**: Append `?stream=0` and send `Accept: application/json`.

**Request body:**
```json
{
  "provider": "openrouter",
  "apiKey": "sk-or-v1-...",
  "messages": [
    { "role": "user", "content": "How do I proxy /api/* to Netlify Functions?" }
  ]
}
```

**Limits (`netlify/server/lib/guards.js`):**
- Max `8` requests per `10 minutes` per `x-cove-session` (`429` on excess)
- Max `24` messages, `6000` total input characters, `8000` chars per message (`400` on excess)
- Max `2` concurrent in-flight chat streams (`429` on excess)

### `POST /api/conversations/analyze`
Generates a short title (≤ 8 words) and 1–3 topic tags (`Deploys`, `Functions`, `Server`, `Redirects`, `Forms`, `Blobs`, `DNS/Domains`, `CLI`, `Billing`, `Debugging`). Falls back deterministically to keyword analysis when no provider key is present.

---

## Knowledge & Research

### `GET /api/knowledge?q=<query>&limit=<1..30>`
Searches Cove's 14 verified CLI claims (`knowledge/netlify-ai.md`) and 30 cached official 2026 Netlify docs. Works publicly with zero API keys.

```bash
curl -s "https://cove-netlify-bot.netlify.app/api/knowledge?q=redirects&limit=5"
```

### `GET /netlify-ai.md`
Returns the shareable Markdown guide containing verified CLI claims, source-backed notes, and changelog.

### `POST /api/knowledge/refresh` *(Localhost + `COVE_LOCAL_AGENTS=1` only)*
Re-fetches all 30 official Netlify docs into `knowledge/cache/`. Returns `403` on public or tunneled hosts.

### `POST /api/research` *(Localhost + `COVE_LOCAL_AGENTS=1` only)*
Refreshes official docs, runs read-only `netlify --version` / `--help` verification probes, and regenerates `knowledge/netlify-ai.md`. Returns `409` if a research job is already running, `403` on public hosts.

---

## Deterministic Tooling APIs (`/api/tools/*`)

Stateless, pure-JS endpoints backed by `public/tools-engine.js`. No API keys or localhost opt-in required; payloads capped at 40,000 characters.

### `POST /api/tools/lint-toml`
Parses, scores (`0–100`, grade `A+`–`F`), and lints a `netlify.toml` string. Pass `"fix": true` to also return deterministic auto-fixes.

```bash
curl -s -X POST http://localhost:8971/api/tools/lint-toml \
  -H 'content-type: application/json' \
  -d '{"toml":"[build]\n  command = \"npm run build\"\n","fix":true}'
```

### `POST /api/tools/resolve-context`
Resolves Netlify's `netlify.toml` deploy context inheritance (`[build]` + `[build.environment]` overridden by `[context.<name>]` + `[context.<name>.environment]`) with key-level provenance. Pass `"includeSplit": true` to extract standalone `_redirects` and `_headers` text.

```bash
curl -s -X POST http://localhost:8971/api/tools/resolve-context \
  -H 'content-type: application/json' \
  -d '{"toml":"[build]\n  publish = \"dist\"\n[context.deploy-preview.environment]\n  ROBOTS_POLICY = \"noindex\"\n","context":"deploy-preview","includeSplit":true}'
```

### `POST /api/tools/simulate-redirects`
Evaluates `_redirects` or `[[redirects]]` TOML rules against a request path (including query params, geo/role conditions, and static-file shadowing). Pass `"convertTo": "toml"` or `"convertTo": "_redirects"` to transpile rules in the same call.

```bash
curl -s -X POST http://localhost:8971/api/tools/simulate-redirects \
  -H 'content-type: application/json' \
  -d '{
    "rules": "/api/* /.netlify/functions/:splat 200\n/about /company 301\n/* /index.html 200",
    "path": "/about",
    "staticFileExists": true,
    "convertTo": "toml"
  }'
```

### `POST /api/tools/inspect-headers`
Evaluates `_headers` or `[[headers]]` TOML blocks against a route path, merges effective headers, and grades security/caching posture. Pass `"convertTo": "toml"` or `"convertTo": "_headers"` for bidirectional conversion.

```bash
curl -s -X POST http://localhost:8971/api/tools/inspect-headers \
  -H 'content-type: application/json' \
  -d '{
    "headers": "/*\n  X-Frame-Options: SAMEORIGIN\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n",
    "path": "/",
    "convertTo": "toml"
  }'
```

### `GET /api/tools/cache-headers` & `POST /api/tools/cache-headers`
Lists Netlify 2026 edge caching presets (`GET`) or generates and validates `Cache-Control`, `Netlify-CDN-Cache-Control` (`durable`, `s-maxage`, `stale-while-revalidate`), `Cache-Tag`, `Netlify-Vary`, `[[headers]]` TOML, and `@netlify/functions` `purgeCache()` code (`POST`).

```bash
curl -s -X POST http://localhost:8971/api/tools/cache-headers \
  -H 'content-type: application/json' \
  -d '{"route":"/blog/*","cdnMaxAge":3600,"swr":86400,"durable":true,"cacheTags":"blog,posts"}'
```

### `POST /api/tools/audit-env`
Audits `.env` text for client-exposed secrets (`VITE_*` / `NEXT_PUBLIC_*`), Netlify Secrets Scanning collisions, duplicate keys, and reserved Netlify system variables, returning metadata and masked `netlify env:set --secret` CLI commands without echoing raw secret values. *(In the browser UI, this tool runs 100% locally and never calls the server.)*

```bash
curl -s -X POST http://localhost:8971/api/tools/audit-env \
  -H 'content-type: application/json' \
  -d '{"env":"VITE_SITE_NAME=Cove\nDATABASE_URL=postgres://user:pass@localhost/db\n","context":"production"}'
```

### `POST /api/tools/diagnose`
Deterministically diagnoses pasted Netlify build logs, deploy failures, HTTP errors, or function stack traces against 18 failure signatures.

```bash
curl -s -X POST http://localhost:8971/api/tools/diagnose \
  -H 'content-type: application/json' \
  -d '{"log":"Task timed out after 10.01 seconds"}'
```

### `GET /api/tools/scaffold` & `POST /api/tools/scaffold`
Lists all 10 2026 Netlify scaffold templates (`GET`) or generates copy-ready JS/TS/HTML starter code (`POST`).

```bash
curl -s -X POST http://localhost:8971/api/tools/scaffold \
  -H 'content-type: application/json' \
  -d '{"template":"ai-gateway-fn","name":"ask","route":"/api/ask","lang":"ts"}'
```

### `POST /api/tools/check-url`
Performs an SSRF-hardened read-only `HEAD` (with `GET` fallback) probe against a public `https://` URL on port 443. Blocks loopback, RFC1918, link-local (`169.254.169.254`), CGNAT, and IPv6 private addresses both syntactically and after DNS lookup. Pass `"checkDiscovery": true` to also check `/robots.txt`, `/sitemap.xml`, and `/llms.txt` on the validated origin.

```bash
curl -s -X POST http://localhost:8971/api/tools/check-url \
  -H 'content-type: application/json' \
  -d '{"url":"https://cove-netlify-bot.netlify.app/","checkDiscovery":true}'
```

### `POST /api/tools/check-dns`
Runs a read-only public DNS (`A`, `AAAA`, `CNAME`, `NS`, `CAA`) and Let's Encrypt SSL readiness check for any validated public domain.

```bash
curl -s -X POST http://localhost:8971/api/tools/check-dns \
  -H 'content-type: application/json' \
  -d '{"domain":"cove-netlify-bot.netlify.app"}'
```

### `POST /api/tools/detect-framework`
Detects a project's framework from raw or parsed `package.json` and generates an optimal, SSR-safe `netlify.toml`.

```bash
curl -s -X POST http://localhost:8971/api/tools/detect-framework \
  -H 'content-type: application/json' \
  -d '{"packageJson":"{\"dependencies\":{\"next\":\"15.0.0\"},\"scripts\":{\"build\":\"next build\"}}"}'
```

### `POST /api/tools/explain-cron`
Validates a Netlify Scheduled Function 5-field UTC cron expression (or `@hourly`/`@daily`/`@weekly`) and returns a plain-English description + the next 5 UTC run timestamps.

```bash
curl -s -X POST http://localhost:8971/api/tools/explain-cron \
  -H 'content-type: application/json' \
  -d '{"expression":"0 */6 * * *","count":5}'
```

---

## Read-Only Netlify Account Linking (`/api/netlify/*`)

| Endpoint | Method | Purpose |
| --- | --- | --- |
| `/api/netlify/status` | `GET` | Current link status, OAuth readiness, redirect URI, and cached sites |
| `/api/netlify/sites?refresh=1` | `GET` | Force-refresh up to 20 sites, build settings, and latest published deploy status |
| `/api/netlify/sites/:siteId/deploys` | `GET` | Fetch up to 8 recent deploys (state, branch, context, commit SHA, duration, error message) |
| `/api/netlify/cli/request` | `POST` | Create a Netlify CLI OAuth ticket (`response_type=ticket`) |
| `/api/netlify/cli/check?ticket=<id>` | `GET` | Poll ticket authorization and seal token into `cove_nf_link` cookie |
| `/api/netlify/oauth/start` | `POST` | Begin Web OAuth 2.0 flow with HMAC-signed `state` |
| `/api/netlify/oauth/callback` | `GET` | Exchange authorization code and set AES-256-GCM `HttpOnly` cookie |
| `/api/netlify/token` | `POST` | Verify a personal access token and seal into `cove_nf_link` cookie |
| `/api/netlify/disconnect` | `POST` | Remove linked session and clear `cove_nf_link` cookie |
