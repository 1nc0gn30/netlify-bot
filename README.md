# Cove — Interactive Community Netlify Bot & Workbench

> **Live App**: [`https://cove-netlify-bot.netlify.app`](https://cove-netlify-bot.netlify.app) · **Shareable Knowledge Guide**: [`/netlify-ai.md`](https://cove-netlify-bot.netlify.app/netlify-ai.md)
>
> *Fan-made community bot and deterministic developer workbench for the Netlify CLI, `netlify.toml`, redirects, headers, Functions, Netlify Server, and Previews. Not an official Netlify product and not affiliated with Netlify.*

<p align="center">
  <img src="./public/assets/cove-stone-idle.webp" alt="Cove mascot — Buoy, a sculpted cream stone with a glowing cyan inlet" width="220" />
</p>

Cove combines an interactive community guide (with its articulated mascot **Buoy**) and a 100% deterministic 7-tool Netlify developer workbench. Chat answers are grounded in **30 official 2026 pages** from [netlify.ai](https://netlify.ai) and [docs.netlify.com](https://docs.netlify.com) — including **AI Gateway**, **Agent Runners**, **Netlify Database**, **Netlify Server**, **Async Workloads**, **Image CDN**, **Cache API**, **Secrets Controller**, **Custom Domains & SSL**, **Functions**, **Blobs**, **Redirects**, and **MCP** — ranked per question, alongside **14 read-only CLI checks** compiled into [`knowledge/netlify-ai.md`](knowledge/netlify-ai.md) and served at `/netlify-ai.md`.

---

## Documentation Index

- **[Architecture & Trust Model](docs/ARCHITECTURE.md)** — Gateway duality (`netlify/functions/cove.js` + `netlify/server/index.js`), query-ranked knowledge grounding, AES-256-GCM OAuth cookies, Signal Bridge leases, and fail-closed localhost enforcement.
- **[HTTP API Reference](docs/API.md)** — Exact contracts, SSE event formats, rate limits, error codes, and `curl` examples for every endpoint.
- **[Workbench & CLI Auditor Guide](docs/WORKBENCH_AND_CLI.md)** — Full `netlify.toml` linting catalog, redirect evaluation & static-file shadowing rules, header security grading rubric, and `scripts/cove-audit.mjs` usage.
- **[Provider Research & OAuth Matrix](design/providers.md)** — Why OpenRouter offers real PKCE inference OAuth while OpenAI/Anthropic/Gemini/xAI use tab-only BYOK keys.
- **[Design Tokens](design/tokens.md)** — Warm Cream Editorial & Obsidian Dark tokens, typography (`Inter Tight` + `IBM Plex Mono`), and layout rules.
- **[Motion Graphics Showreel Prompt](prompts/motion_graphics_showreel.md)** — 15-second launch film brief anchored on Buoy's ceramic-and-cyan geometry.

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph Client["Browser Client (public/)"]
    UI["Buoy Interactive Bot + Chat UI\n(app.js, mascot.js, slash commands)"]
    WB["7-Tool Workbench & Docs Explorer\n(workbench.js + tools-engine.js)"]
    KEYS["Tab sessionStorage\n(BYOK / OpenRouter PKCE)"]
  end

  subgraph Gateway["Netlify Runtime"]
    FN["netlify/functions/cove.js\nBuffered HTTP/2 Gateway"]
    SRV["netlify/server/index.js\nNetlify Server Primitive"]
    APP["netlify/server/lib/app.js\nRouter, Rate Limits & Guards"]
  end

  subgraph Engines["Core Engines"]
    KN["knowledge.js + research.js\nQuery-Ranked Docs & CLI Claims"]
    TE["netlify-tools.js\n(re-exports tools-engine.js)"]
    ACCT["netlify-account.js\nRead-Only OAuth + AES-256-GCM Cookie"]
    GATE["local-access.js (Fail-Closed)\nLocal CLIs + Signal Bridge (:8102)"]
  end

  UI --> FN
  UI --> SRV
  KEYS -. per-request header/body .-> APP
  WB -. offline-first .-> WB
  FN --> APP
  SRV --> APP
  APP --> KN
  APP --> TE
  APP --> ACCT
  APP --> GATE
```

---

## Key Capabilities

### 1. Interactive Cove Bot, Key-Free Mode & Grounded Chat
- **Query-Ranked 2026 Knowledge Grounding**: Ranks 30 cached official Netlify sources against each user question before assembling the prompt budget.
- **Key-Free Mode (`/docs` & `/diagnose`)**: Toggle **Key-Free** right in the chat header (or run `/docs <topic>` and `/diagnose <error>`) to search all 30 official docs, 14 verified CLI claims, and 18 deterministic error signatures with **zero API key required**.
- **Chat-to-Workbench Handoff**: Any `toml` or `_redirects` code fence in Cove's replies displays a **Load in Studio** or **Test in Simulator** button that loads the snippet straight into the Workbench.
- **BYOK, OpenRouter PKCE & Opt-In Netlify AI Gateway**: Bring your own OpenAI, Anthropic, Google Gemini, or xAI key (tab `sessionStorage`), sign in via OpenRouter PKCE, or opt in to Netlify's auto-injected AI Gateway (`COVE_ENABLE_AI_GATEWAY=1`).
- **Read-Only Netlify Site Inspector + Conversation Import/Export**: Link a Netlify account via CLI ticket, Web OAuth, or PAT to expand recent deploy history (`GET /api/netlify/sites/:id/deploys`), load site build settings into Studio, or probe live headers. Conversations support Markdown export, JSON backup, and JSON import.

### 2. Deterministic 7-Tool Netlify Workbench (`public/tools-engine.js`)
The exact same zero-dependency engine powers the in-browser Workbench (with drag-and-drop file import on every editor), stateless `/api/tools/*` HTTP routes, local CLI auditor, and Cove's 14-tool MCP server:
1. **`netlify.toml` Studio, Auditor, Context Cascade, `package.json` Auto-Generator & Auto-Fixer**: 5 presets + local `netlify.toml` / `package.json` import & drag-drop (auto-detects Next.js, Astro, Remix, Nuxt, SvelteKit, Vite, Netlify Server to emit SSR-safe configs) + **Deploy Context Cascade** simulator (`production` / `deploy-preview` / `branch-deploy` / custom branch provenance) + **Split** extractor (`_redirects` & `_headers`) + PR-ready Markdown audit export (`Audit MD`) + one-click Auto-Fix (repairs missing publish, EOL Node, invalid bundler, shadowed catch-alls, missing security headers).
2. **Redirect Simulator, Batch Matrix & TOML Transpiler**: Parses `_redirects` and `[[redirects]]` TOML, evaluates splats, params, query strings, `Country`/`Language`/`Role` conditions, and static-file shadowing (`301` vs `301!`), includes a multi-route **Batch Matrix** view, and converts bidirectionally between `_redirects` and TOML.
3. **Headers, Live Edge Probe, 2026 Cache-Tag Builder & Custom Domain DNS/SSL Inspector**: Merges offline `_headers` / `[[headers]]` with bidirectional `_headers` ↔ TOML conversion, probes any public `https://` site (`POST /api/tools/check-url`, SSRF-hardened) for Netlify Edge CDN telemetry & live `/robots.txt`/`/sitemap.xml`/`/llms.txt`, builds `Netlify-CDN-Cache-Control` (`durable`, `s-maxage`, `stale-while-revalidate`) + `Cache-Tag` + `Netlify-Vary` + `purgeCache()` code, and audits live public DNS (`A 75.2.60.5`, `CNAME`, Netlify NS1, Let's Encrypt CAA records).
4. **Local `.env` & Secrets Scanner Auditor (`netlify-platform-tools.js`)**: Runs **100% client-side in the browser** (zero bytes transmitted). Flags client-exposed prefixes (`VITE_*`, `NEXT_PUBLIC_*`, etc.) paired with secret keys/patterns that break Netlify Secrets Scanning, catches duplicate keys & reserved Netlify system vars, and generates masked `netlify env:set --secret` CLI commands without echoing secret values.
5. **Error Doctor (`netlify-diagnostics.js`)**: Deterministically diagnoses 18 Netlify build, deploy, SPA 404, timeout, ESM/CJS, Blobs, AI Gateway, Secrets Scanner, CORS, OOM, SSL/CAA, and Database error signatures with copyable fixes and official doc links.
6. **2026 Platform Scaffolder & Live UTC Cron Visualizer (`netlify-scaffolder.js`)**: Generates downloadable JS & TS starter files for 10 current Netlify primitives (Functions v2, Background, Scheduled Cron with live UTC next-5-run simulator, Edge, Netlify Server SSE, Blobs, Database, AI Gateway, Async Workloads, and Forms).
7. **CLI & 2026 Platform Forge**: Builds copy-ready commands for `dev`, `deploy`, `agents:create`, `database`, `create`, `functions:invoke`, `env:set`, `blobs:list`, `login --request`, `init`, plus **MCP + Skills** setup and a live **Netlify Image CDN (`/.netlify/images`)** URL builder.

### 3. Local CLI Auditor, 14-Tool Cove MCP Server & AX Discovery
- **Repo Auditor CLI** (auto-detects framework from `package.json`, supports PR Markdown, deploy context cascade, local `.env` audit, UTC cron check, live DNS/CAA check, error diagnosis & live URL probe):
  ```bash
  npm run audit
  node scripts/cove-audit.mjs . --format markdown
  node scripts/cove-audit.mjs . --context deploy-preview
  node scripts/cove-audit.mjs --env .env --context production
  node scripts/cove-audit.mjs --cron "0 */6 * * *"
  node scripts/cove-audit.mjs --check-dns cove-netlify-bot.netlify.app
  node scripts/cove-audit.mjs --diagnose "Task timed out after 10 seconds"
  node scripts/cove-audit.mjs --check-url https://cove-netlify-bot.netlify.app/
  ```
- **Cove MCP Server (stdio JSON-RPC 2.0)** — 14 tools + 2 live knowledge resources (`cove://knowledge/netlify-ai.md`, `cove://knowledge/index.json`):
  ```bash
  npm run mcp
  ```
- **AX Machine-Readable Discovery**: [`/llms.txt`](https://cove-netlify-bot.netlify.app/llms.txt), [`/.well-known/agent.json`](https://cove-netlify-bot.netlify.app/.well-known/agent.json), and [`/netlify-ai.md`](https://cove-netlify-bot.netlify.app/netlify-ai.md).

---

## Quickstart (Local Development)

Requires **Node.js 24+** and **Netlify CLI 27.20.0+**.

```bash
git clone https://github.com/1nc0gn30/netlify-bot.git
cd netlify-bot
npm install
cp .env.example .env
npm run dev
```

Open `http://localhost:8971`.

To opt in to localhost-only host CLI agents (`agy`, Hermes Agent, Muse, Grok CLI):

```bash
COVE_LOCAL_AGENTS=1 npm run dev
```

---

## HTTP API Summary

| Method & Route | Access | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | Health check and local-agent gate status |
| `GET /api/status` | Public | Active provider readiness, CLI version (local), knowledge cache stats |
| `GET /api/providers` | Public | Cloud provider catalog and localhost-only detected CLIs |
| `POST /api/chat` | Public (BYOK) | Streaming SSE (`Accept: text/event-stream`) or JSON (`?stream=0`) chat |
| `POST /api/conversations/analyze` | Public | Auto-title & tag a conversation thread (model + keyword fallback) |
| `GET /api/knowledge?q=<query>` | Public | Search verified CLI claims and cached official Netlify docs |
| `POST /api/tools/lint-toml` | Public | Parse, score, lint, and optionally auto-fix (`fix: true`) a `netlify.toml` |
| `POST /api/tools/resolve-context` | Public | Resolve `[build]` + `[context.*]` inheritance & extract split `_redirects` / `_headers` |
| `POST /api/tools/simulate-redirects` | Public | Evaluate `_redirects` / TOML rules (single or batch `paths[]`) & transpile |
| `POST /api/tools/inspect-headers` | Public | Evaluate effective response headers, grade security, and convert `_headers` ↔ TOML |
| `GET/POST /api/tools/cache-headers` | Public | Build 2026 `Netlify-CDN-Cache-Control`, `Cache-Tag`, `Netlify-Vary` & `purgeCache()` code |
| `POST /api/tools/audit-env` | Public | Audit `.env` for client-exposed secrets & emit masked `netlify env:set --secret` commands |
| `POST /api/tools/diagnose` | Public | Deterministically diagnose 18+ Netlify build/deploy/function/Blobs/DNS errors |
| `GET/POST /api/tools/scaffold` | Public | Generate copy-ready 2026 JS/TS starter code for 10 Netlify primitives |
| `POST /api/tools/check-url` | Public | SSRF-hardened read-only HTTPS probe returning live headers, Netlify Edge CDN & discovery files |
| `POST /api/tools/check-dns` | Public | Read-only public DNS & Let's Encrypt CAA audit verifying Netlify Load Balancer, CNAME & NS1 |
| `POST /api/tools/detect-framework` | Public | Detect framework from `package.json` and generate an optimal SSR-safe `netlify.toml` |
| `POST /api/tools/explain-cron` | Public | Validate 5-field UTC Scheduled Function cron expressions & compute next 5 UTC run timestamps |
| `GET /netlify-ai.md` | Public | Shareable Markdown guide of verified CLI claims & source-backed notes |
| `GET/POST /api/netlify/*` | Public | Read-only Netlify account linking (CLI ticket, Web OAuth, PAT) & `/sites/:id/deploys` |
| `POST /api/knowledge/refresh` | Localhost only | Re-fetch all 30 official Netlify sources into `knowledge/cache/` |
| `POST /api/research` | Localhost only | Refresh sources, run 14 read-only CLI checks, and rebuild `knowledge/netlify-ai.md` |

See **[docs/API.md](docs/API.md)** for full request/response schemas and `curl` examples.

---

## Environment Variables

| Variable | Default | Scope | Purpose |
| --- | --- | --- | --- |
| `COVE_PUBLIC_ORIGIN` | `https://cove-netlify-bot.netlify.app` | Prod / Dev | Canonical public origin for OAuth redirects and OpenRouter `HTTP-Referer` |
| `NETLIFY_OAUTH_CLIENT_ID` | *(empty)* | Prod / Dev | Netlify Web OAuth app Client ID |
| `NETLIFY_OAUTH_CLIENT_SECRET` | *(empty)* | Prod / Dev (secret) | Netlify Web OAuth Client Secret (also fallback cookie sealing key) |
| `NETLIFY_OAUTH_REDIRECT_URI` | `<origin>/api/netlify/oauth/callback` | Prod / Dev | Exact OAuth callback URI registered on `app.netlify.com` |
| `NETLIFY_CLI_OAUTH_CLIENT_ID` | *(from local CLI)* | Prod / Dev | Enables Option 1 CLI login-ticket flow on serverless deployments |
| `COVE_SESSION_SECRET` | *(fallback)* | Prod / Dev (secret) | Dedicated secret for HMAC OAuth state & AES-256-GCM session cookies |
| `COVE_ENABLE_AI_GATEWAY` | `0` | Prod / Dev | Set `1` to opt in to Netlify's auto-injected AI Gateway provider (default off to avoid surprise credit burn) |
| `COVE_AI_GATEWAY_MODEL` | *(auto)* | Prod / Dev | Optional model override when `COVE_ENABLE_AI_GATEWAY=1` |
| `COVE_LOCAL_AGENTS` | `0` | **Localhost only** | Set `1` only on local `npm run dev` to enable local host CLIs (never in prod) |
| `COVE_PROVIDER` | `agy` (local) | Local / Prod | Optional default provider ID override |
| `COVE_OPENROUTER_MODEL` / `COVE_OPENAI_MODEL` / `COVE_ANTHROPIC_MODEL` / `COVE_GEMINI_MODEL` / `COVE_XAI_MODEL` | See `cloud-providers.js` | Prod / Dev | Override default model ID per cloud provider |
| `ZOTH_BRIDGE_URL` | `http://127.0.0.1:8102` | Localhost only | Zoth Sovereign Agent Signal Bridge URL for `agy` execution leases |

---

## Deploying to Netlify

1. Link or initialize the Netlify site:
   ```bash
   netlify init   # or: netlify link
   ```
2. Set optional production OAuth environment variables:
   ```bash
   netlify env:set NETLIFY_OAUTH_CLIENT_ID "<client-id>" --secret --context production
   netlify env:set NETLIFY_OAUTH_CLIENT_SECRET "<client-secret>" --secret --context production
   netlify env:set NETLIFY_OAUTH_REDIRECT_URI "https://<site>.netlify.app/api/netlify/oauth/callback" --context production
   netlify env:set COVE_PUBLIC_ORIGIN "https://<site>.netlify.app" --context production
   ```
3. Register the exact Redirect URI in [app.netlify.com → User settings → Applications](https://app.netlify.com/user/applications).
4. Deploy:
   ```bash
   netlify deploy --prod
   ```

---

## Security & Trust Model

- **Fail-closed local agents**: `COVE_LOCAL_AGENTS` defaults to off (`0`). Even when enabled locally, `netlify/server/lib/local-access.js` rejects any request arriving via `*.netlify.live`, `*.netlify.app`, non-localhost `Host`/`Origin`/`Referer`, or non-loopback `x-forwarded-*` / `x-nf-client-connection-ip` headers with `403`.
- **No shell execution**: Read-only CLI checks (`cli-test.js`) execute `execFile` against a strict allowlist (`netlify --version`, `netlify --help`, `netlify <cmd> --help`) with timeouts. Local CLI probes (`local-clis.js`) read at most 2 KB of file headers to filter wrappers without loading native ELF binaries into memory.
- **Zero token leakage**: Cloud API keys stay in browser tab `sessionStorage`; Netlify OAuth tokens stay in AES-256-GCM `HttpOnly; Secure; SameSite=Lax` cookies (`cove_nf_link`) or gitignored `0600` local files (`logs/cove-account-sessions.json`) and are never logged or written to `/netlify-ai.md`.
- **Rate limits & payload caps**: Per-session throttling (`8 req / 10 min` for chat/research, `20 / 10 min` for analysis), max concurrency `2`, and input size caps enforced server-side.

---

## Testing & Verification

```bash
# Run all unit, security, tooling engine, and guardrail tests
npm run test:all

# Run the Cove CLI repository auditor
npm run audit

# Full secret scan (requires gitleaks)
npm run gitleaks
```

---

## Attribution & Support

Engineered by **Neal Frazier Tech** ([@1nc0gn30](https://github.com/1nc0gn30)) • [NullAI Platform](https://nullai.tech)  
Licensed under the [MIT License](LICENSE).

Cove is 100% free and open access with zero paywalls. If it helps you ship faster:
- ☕ [Buy Us a Coffee (Stripe)](https://buy.stripe.com/3cIfZg27PdKo2D64Ocfw40X)
- ◎ Solana Tip: `GG2eQbVh8ut1BK6j1A2tz7pSySdLpD38BgyEhGcxdXoK`
