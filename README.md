# Cove — Interactive Community Netlify Bot & Workbench

> **Live App**: [`https://cove-netlify-bot.netlify.app`](https://cove-netlify-bot.netlify.app) · **Shareable Knowledge Guide**: [`/netlify-ai.md`](https://cove-netlify-bot.netlify.app/netlify-ai.md)
>
> *Fan-made community bot and deterministic developer workbench for the Netlify CLI, `netlify.toml`, redirects, headers, Functions, Netlify Server, and Previews. Not an official Netlify product and not affiliated with Netlify.*

<p align="center">
  <img src="./public/assets/cove-stone-idle.webp" alt="Cove mascot — Buoy, a sculpted cream stone with a glowing cyan inlet" width="220" />
</p>

Cove combines an interactive community guide (with its articulated mascot **Buoy**) and a 100% deterministic Netlify configuration workbench. Chat answers are grounded in 14 official pages from [netlify.ai](https://netlify.ai) and [docs.netlify.com](https://docs.netlify.com) ranked per question, alongside read-only CLI checks (`netlify --version`, `netlify --help`, `netlify <command> --help`) compiled into [`knowledge/netlify-ai.md`](knowledge/netlify-ai.md) and served at `/netlify-ai.md`.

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
    WB["4-Tool Workbench & Docs Explorer\n(workbench.js + tools-engine.js)"]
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

### 1. Interactive Cove Bot & Grounded Chat
- **Query-Ranked Knowledge Grounding**: Ranks the 14 cached official Netlify sources against each user question before assembling the prompt budget so deep topics (Redirects, Blobs, Forms, Edge Functions, CLI flags) are never truncated out.
- **No-Key Grounded Docs Search (`/docs <topic>`)**: Visitors with no AI API key can still type `/docs redirects` or browse the in-app **Documentation Explorer** powered by `GET /api/knowledge`.
- **Chat-to-Workbench Handoff**: Any `toml` or `_redirects` code fence in Cove's replies displays a **Load in Studio** or **Test in Simulator** button that loads the snippet straight into the Workbench.
- **BYOK & OpenRouter PKCE**: Bring your own OpenAI, Anthropic, Google Gemini, or xAI key (stored strictly in browser tab `sessionStorage`) or sign in via official OpenRouter OAuth PKCE.
- **Local Conversation History**: Browser-local thread persistence with automatic titling, fixed-vocabulary tagging, search, Markdown export, and JSON export.

### 2. Deterministic Netlify Workbench (`public/tools-engine.js`)
The exact same zero-dependency module powers the in-browser Workbench, the stateless `/api/tools/*` HTTP routes, and the local CLI auditor:
1. **`netlify.toml` Studio, Auditor & Auto-Fixer**: Generates configs across 5 presets (Static/SPA, Functions+Blobs, Netlify Server, Edge+Security, Monorepo), grades configs `A+` to `F` (`0–100`), catches shadowed redirects, loops, EOL Node versions, invalid `node_bundler` values, immutable HTML caching, and hardcoded secret leaks, and repairs common issues in one click.
2. **Redirect & Rewrite Simulator + TOML Transpiler**: Parses both `_redirects` and `[[redirects]]` TOML, evaluates splats (`*`), named params (`:slug`), query strings (`?id=42`), geo/role conditions (`Country=us`), and **static-file shadowing** (`301` vs `301!`), displays a line-by-line evaluation trace, and converts bidirectionally between `_redirects` and `netlify.toml`.
3. **Headers & Security Inspector**: Merges matching `_headers` or `[[headers]]` blocks for any URL path, previews effective response headers, checks clickjacking/MIME/referrer/permissions/CSP rules, and flags immutable HTML caching bugs.
4. **CLI Command Forge**: Builds copy-ready `netlify dev`, `deploy`, `functions:invoke`, `env:set`, `blobs:list`, `login --request`, and `init` commands with editable arguments and CLI exit-code reference.

### 3. Local Repository CLI Auditor (`scripts/cove-audit.mjs`)
Audit any local Netlify repository from your terminal or CI pipeline:

```bash
# Audit current repo (human-readable report)
npm run audit

# Audit any repo with custom redirect/header paths and JSON output
node scripts/cove-audit.mjs ../my-site --test-path /api/users --headers-path / --json

# Apply safe deterministic fixes to netlify.toml
node scripts/cove-audit.mjs . --fix
```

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
| `POST /api/tools/simulate-redirects` | Public | Evaluate `_redirects` / TOML rules with trace & optional conversion |
| `POST /api/tools/inspect-headers` | Public | Evaluate effective response headers and security grade for a path |
| `GET /netlify-ai.md` | Public | Shareable Markdown guide of verified CLI claims & source-backed notes |
| `GET/POST /api/netlify/*` | Public | Read-only Netlify account linking (CLI ticket, Web OAuth, PAT) |
| `POST /api/knowledge/refresh` | Localhost only | Re-fetch all 14 official Netlify sources into `knowledge/cache/` |
| `POST /api/research` | Localhost only | Refresh sources, run read-only CLI checks, and rebuild `knowledge/netlify-ai.md` |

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
