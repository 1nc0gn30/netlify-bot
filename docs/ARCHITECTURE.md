# Cove Architecture & Engineering Design

This document details how Cove's runtime gateways, grounded knowledge pipeline, deterministic tooling engine, provider layer, and fail-closed security boundaries work together.

---

## 1. Dual Runtime Gateway (`netlify/functions/cove.js` + `netlify/server/index.js`)

Cove exports one shared Web-Standard `Request -> Response` router in [`netlify/server/lib/app.js`](../netlify/server/lib/app.js) (`handleRequest(req)`), mounted through two Netlify primitives:

1. **Buffered Netlify Function Gateway** ([`netlify/functions/cove.js`](../netlify/functions/cove.js)):
   - Matches `/api/*` and `/netlify-ai.md` before Netlify Server.
   - Passes `text/event-stream` SSE responses straight through for streaming chat tokens.
   - Buffers non-SSE responses with an explicit `Content-Length` and strips HTTP/1.1 hop-by-hop headers (`connection`, `keep-alive`, `transfer-encoding`). This prevents HTTP/2 edge resets during `netlify dev --live` tunneling and works reliably on production Netlify Lambda Functions.
   - Bundled via `esbuild` with `included_files = ["knowledge/**"]` in `netlify.toml` so cached official docs and `knowledge/netlify-ai.md` are available in serverless cold starts.
2. **Netlify Server Entry Point** ([`netlify/server/index.js`](../netlify/server/index.js)):
   - Uses `@netlify/server` lifecycle hooks (`onStart`, `onShutdown`) to run `boot()` (knowledge freshness check + scheduled 6-hour refresh + optional local CLI startup probe) and drain cleanly on shutdown.

---

## 2. Grounded Knowledge & Research Pipeline

Files: [`netlify/server/lib/knowledge.js`](../netlify/server/lib/knowledge.js), [`netlify/server/lib/research.js`](../netlify/server/lib/research.js), [`netlify/server/lib/cli-test.js`](../netlify/server/lib/cli-test.js), [`netlify/server/lib/paths.js`](../netlify/server/lib/paths.js).

### Source Refresh & Storage
- Fetches **30 official 2026 Netlify documentation endpoints** (`netlify.ai`, `docs.netlify.com/llms.txt`, AI Gateway, Agent Runners, Agent Setup/MCP/Skills, Netlify Server, Functions, Edge Functions, Async Workloads, Netlify Database + Getting Started, Blobs, Image CDN, Caching & Cache API, File-Based Config, Env Vars, Secrets Controller, Build Plugins, Custom Domains, HTTPS/SSL, DNS Troubleshooting, Forms, Redirects, CLI, Preview Servers, `netlify dev` CLI docs).
- Strips HTML scripts/styles when needed, caps each file at 40,000 characters, writes Markdown snapshots to `knowledge/cache/<id>.md`, and indexes fetch status in `knowledge/cache/index.json`.

### Query-Aware Context Ranking
- Previously, concatenating all 14 files in fixed catalog order caused later topics (`redirects`, `forms`, `cli`, `preview-servers`) to be truncated at the `48,000`-character prompt ceiling.
- `buildPromptKnowledge({ query, maxChars })` now:
  1. Always places the verified community guide (`knowledge/netlify-ai.md`) and `netlify-ai` source at the top.
  2. Tokenizes the latest user message(s) (removing stopwords) and scores every cached official doc by ID, title, and body term frequency.
  3. Sorts the highest-relevance sources first so the exact official documentation for the visitor's question lands inside the context window.

### Verified Claims & Read-Only Research
- `POST /api/research` (strictly localhost-only) refreshes official sources, executes baseline CLI verification checks through `runSafeNetlify()` (strict `execFile` allowlist permitting only `netlify --version`, `netlify --help`, and `netlify <subcommand> --help`), optionally collects read-only proposals from the active local agent, verifies every proposal against real CLI help output, appends an entry to `knowledge/changelog.json`, and regenerates `knowledge/netlify-ai.md`.
- `GET /api/knowledge?q=<query>` exposes both parsed verified claims and cached official sources to the browser Documentation Explorer and the `/docs <query>` chat slash command.

---

## 3. Shared Deterministic Tooling Engine

Files: [`public/tools-engine.js`](../public/tools-engine.js), [`netlify/server/lib/netlify-tools.js`](../netlify/server/lib/netlify-tools.js), [`public/workbench.js`](../public/workbench.js), [`scripts/cove-audit.mjs`](../scripts/cove-audit.mjs).

A single zero-dependency ES module (`public/tools-engine.js`) serves three surfaces with identical semantics:

| Surface | Entry Point | Runtime |
| --- | --- | --- |
| In-browser Workbench | `public/workbench.js` (`<script type="module">`) | 100% client-side, works offline |
| Stateless HTTP Tooling API | `netlify/server/lib/netlify-tools.js` → `app.js` | Netlify Functions / Netlify Server |
| Local & CI Repo Auditor | `scripts/cove-audit.mjs` (`npm run audit`) | Node.js 24+ CLI |
| Stdio MCP Server | `scripts/cove-mcp-server.mjs` (`npm run mcp`) | JSON-RPC 2.0 MCP over stdio |

### Live HTTPS Probe, DNS/CAA Inspector & Opt-In Netlify AI Gateway
- **`netlify/server/lib/url-probe.js`** (`POST /api/tools/check-url`) allows read-only inspection of live `https://` headers, Netlify Edge CDN markers (`server: Netlify`, `x-nf-request-id`, `cache-status`), and optional `/robots.txt` / `/sitemap.xml` / `/llms.txt` discovery checks. It blocks HTTP, non-443 ports, credentials, local/internal hostnames, and all loopback/RFC1918/link-local/CGNAT/IPv6-private IP ranges both syntactically and after DNS lookup.
- **`netlify/server/lib/dns-probe.js`** (`POST /api/tools/check-dns`) performs read-only public DNS lookups (`A`, `AAAA`, `CNAME`, `NS`, `CAA`) on validated public domains to verify Netlify Load Balancer (`75.2.60.5`), `*.netlify.app` CNAME, Netlify DNS (`*.nsone.net`), conflicting apex A records, and Let's Encrypt CAA compliance.
- **`netlify/server/lib/ai-gateway.js`** detects Netlify's auto-injected AI Gateway variables (`OPENAI_*`, `OPENROUTER_*`, `ANTHROPIC_*`, `GEMINI_*`, `NETLIFY_AI_GATEWAY_*`), surfaces runtime status in `/api/health` and `/api/status`, and remains fail-closed unless `COVE_ENABLE_AI_GATEWAY=1` is explicitly set by the site operator.

Because `public/tools-engine.js` uses zero Node built-ins, `esbuild` bundles it into `netlify/functions/cove.js` automatically while browsers import it natively as an ES module.

---

## 4. Fail-Closed Local Agent Gate & Signal Bridge

Files: [`netlify/server/lib/local-access.js`](../netlify/server/lib/local-access.js), [`netlify/server/lib/local-clis.js`](../netlify/server/lib/local-clis.js), [`netlify/server/lib/agy.js`](../netlify/server/lib/agy.js), [`netlify/server/lib/signal-bridge.js`](../netlify/server/lib/signal-bridge.js).

### Fail-Closed Invariant
Loopback TCP peer checks alone are insufficient because `netlify dev --live` tunnels arrive from `::1`. Therefore `inspectLocalAccess(req)` requires **every** condition simultaneously:
1. `COVE_LOCAL_AGENTS` is explicitly set to `1`/`true`/`yes` on the server process.
2. `Host` resolves to `localhost`, `127.0.0.1`, or `[::1]` on the expected dev port (`PORT` / `COVE_PORT` / `8971`).
3. No header contains a public `*.netlify.live` or `*.netlify.app` hostname.
4. `x-forwarded-host` (if present) is localhost on the expected port; `x-forwarded-for`, `x-real-ip`, `x-nf-client-connection-ip`, `x-nf-client-ip`, and `forwarded` (if present) contain exclusively loopback addresses.
5. `Origin` and `Referer` (if present) are localhost URLs on the expected port.

Any failure returns `403` (`code: "local-agents-forbidden"`) on `/api/chat` (for local providers), `/api/research`, and `/api/knowledge/refresh`, and hides local providers + Signal Bridge state from `/api/providers` and `/api/status`.

### Fast Binary-Safe CLI Probing
`local-clis.js` inspects candidate binaries by reading **at most 2,048 bytes** via `openSync`/`readSync` and short-circuiting on ELF magic bytes (`\x7fELF`) or NUL bytes. This prevents blocking the event loop on large compiled CLI binaries (e.g., 300 MB+ `agy` / `grok` executables) while still filtering out interactive wrapper scripts (`claude`, `codex`).

### Sovereign Agent Signal Bridge (`:8102`)
When `agy` runs on a local ZothOS host, `AgyProvider` requests a lease via `POST /api/agents/authorize`, passes `ZOTH_BRIDGE_AUTHORIZED` and `ZOTH_BRIDGE_LEASE_ID` in a tightly allowlisted spawn environment, and releases the lease via `POST /api/agents/release` in `finally`. If the bridge is unreachable, it falls back cleanly to direct `agy --print --sandbox`; if the bridge is up and explicitly denies the lease (`403`/`429`), Cove honors the denial and refuses to bypass policy.

---

## 5. Stateless Read-Only Netlify Account Linking

File: [`netlify/server/lib/netlify-account.js`](../netlify/server/lib/netlify-account.js).

All three flows (CLI login ticket, Netlify Web OAuth, Personal Access Token) verify the token against `https://api.netlify.com/api/v1/user` and fetch up to 20 sites (`GET /sites?per_page=20`).

- **OAuth State**: Signed with HMAC-SHA256 (`v1.<base64url-payload>.<sig>`) and verified via `timingSafeEqual`, allowing callbacks to succeed across cold serverless instances without shared RAM.
- **Session Cookie (`cove_nf_link`)**: Sealed with AES-256-GCM (`12-byte IV || 16-byte auth tag || ciphertext`), marked `HttpOnly; SameSite=Lax; Max-Age=86400` (+ `Secure` on HTTPS). JavaScript in the browser can never read the token.
- **Local Dev Store**: Mirrors active links in gitignored `0600` `logs/cove-account-sessions.json` (falling back to `/tmp` on read-only Lambda filesystems) with `stat` mtime/size stamp checking so external edits reload automatically.
