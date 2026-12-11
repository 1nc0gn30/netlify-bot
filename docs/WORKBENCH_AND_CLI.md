# Cove Workbench & CLI Auditor Specification

Cove's deterministic tooling engine lives in [`public/tools-engine.js`](../public/tools-engine.js) (with modular companions [`public/netlify-diagnostics.js`](../public/netlify-diagnostics.js), [`public/netlify-scaffolder.js`](../public/netlify-scaffolder.js), and [`public/netlify-platform-tools.js`](../public/netlify-platform-tools.js)). It runs identically in:
- The interactive 7-tool browser Workbench (`#workbench`)
- The stateless HTTP routes (`/api/tools/*`)
- The local & CI repository auditor (`scripts/cove-audit.mjs`)
- Cove's zero-dependency stdio MCP server (`scripts/cove-mcp-server.mjs` — 11 tools + 2 resources)

---

## 1. `netlify.toml` Linter Rules & Grading

Every audit starts at **100 points** (`A+`: ≥95, `A`: ≥88, `B`: ≥76, `C`: ≥62, `D`: ≥45, `F`: <45) and applies deterministic penalties:

| Code | Severity | Penalty | Trigger |
| --- | --- | --- | --- |
| `TOML_SYNTAX` | `error` | -20 | Unclosed `[section]` / `[[array]]`, unbalanced quotes, or malformed assignment |
| `HARDCODED_SECRET` | `error` | -25 | Secret pattern (`sk-`, `sk-ant-`, `sk-or-v1-`, `nfp_`, `ghp_`, `AIza`, `AKIA`) inside `[build.environment]` or `[context.*.environment]` |
| `REDIRECT_LOOP` | `error` | -20 | Unconditional `[[redirects]]` where `from === to` |
| `INVALID_BUNDLER` | `error` | -15 | `[functions].node_bundler` not in `{"esbuild", "zisi", "nft"}` |
| `INCOMPLETE_REDIRECT` | `error` | -15 | `[[redirects]]` missing `from` or `to` |
| `HEADER_MISSING_FOR` | `error` | -12 | `[[headers]]` block missing `for = "/..."` |
| `SHADOWED_REDIRECT` | `warn` | -15 | Any redirect rule placed after an unconditional `from = "/*"` catch-all |
| `MISSING_PUBLISH` | `warn` | -12 | Missing `publish = "..."` under `[build]` |
| `IMMUTABLE_HTML_CACHE` | `warn` | -12 | `Cache-Control` containing `immutable` scoped to `/*` or `/` |
| `UNUSUAL_STATUS` | `warn` | -10 | Redirect status outside `{200, 301, 302, 303, 307, 308, 404, 410, 451}` |
| `EOL_NODE_VERSION` | `warn` | -8 | `NODE_VERSION` major version `< 18` |
| `NO_HEADERS` | `warn` | -8 | No `[[headers]]` blocks present |
| `MISSING_SEC_HEADERS` | `info` | -2 each | Missing `X-Frame-Options` (or CSP `frame-ancestors`), `X-Content-Type-Options`, or `Referrer-Policy` on `/*` |
| `ROOT_PUBLISH` | `info` | -3 | `publish = "."` or `"/"` (advisory to avoid exposing config files) |

### Deterministic Auto-Fix (`autoFixNetlifyToml`), Deploy Context Cascade & File Split
- **Auto-Fix** repairs missing `[build].publish`, shadowed `from = "/*"` catch-alls, and missing baseline `[[headers]]`.
- **Deploy Context Cascade (`resolveContextConfig`)** merges `[build]` + `[build.environment]` with `[context.<name>]` + `[context.<name>.environment]` (`production`, `deploy-preview`, `branch-deploy`, or custom branches) with key-level source provenance and warnings.
- **Split Extractor (`extractSplitFiles`)** extracts standalone `_redirects` and `_headers` publish files from any `netlify.toml`.

---

## 2. Redirect & Rewrite Simulator

- **Auto-detects format**: accepts both `_redirects` lines and `netlify.toml` `[[redirects]]` blocks.
- **Matching rules**:
  - Top-to-bottom first-match evaluation
  - Exact paths, named placeholders (`:slug`, `:id`), and splats (`*` → `:splat`)
  - Query parameter constraints (`id=:id`) extracted from incoming `?key=value`
  - Conditions (`Country=us,ca`, `Language=en`, `Role=admin`)
- **Static-File Shadowing (`staticFileExists`)**:
  - When `staticFileExists` is enabled and a matching rule does **not** set `!` / `force = true`, Netlify skips the rule and serves the static file (`SHADOWED_BY_FILE` in the step trace).
  - Forced rules (`301!`, `200!`, `force = true`) override existing static files.
- **Bidirectional Transpiler**:
  - `convertRedirectsToToml()` and `convertTomlRedirectsToFile()` preserve `status`, `force`, `query`, and `conditions`.

---

## 3. Headers, Live Edge Probe & 2026 Cache-Tag Builder

- Parses `_headers` or `[[headers]]` TOML blocks, merges matching path blocks top-to-bottom, and supports bidirectional `_headers` ↔ `[[headers]]` conversion (`convertHeadersToToml` / `convertTomlHeadersToFile`).
- **Live HTTPS Edge Probe (`POST /api/tools/check-url`)**: SSRF-hardened read-only probe detecting Netlify Edge CDN headers (`server`, `x-nf-request-id`, `cache-status`) and verifying `/robots.txt`, `/sitemap.xml`, and `/llms.txt`.
- **2026 Edge Cache & Purge Builder (`buildNetlifyCacheHeaders`)**: Generates `Cache-Control`, `Netlify-CDN-Cache-Control` (`durable`, `s-maxage`, `stale-while-revalidate`), `Cache-Tag`, `Netlify-Vary`, TOML `[[headers]]`, and `@netlify/functions` `purgeCache()` code while flagging browser/CDN caching pitfalls.

---

## 4. Local `.env` & Secrets Scanner Auditor (`auditEnvFile`)

- Runs **100% locally in the browser** (zero bytes sent over the network) and via CLI (`--env`) or MCP (`cove_audit_env`).
- Detects browser-exposed client prefixes (`VITE_*`, `NEXT_PUBLIC_*`, `PUBLIC_*`, `REACT_APP_*`, `NUXT_PUBLIC_*`, `GATSBY_*`) paired with secret names or credential patterns that break Netlify Secrets Scanning and leak into public JS bundles.
- Flags duplicate keys, reserved Netlify read-only system vars (`CONTEXT`, `DEPLOY_PRIME_URL`, `SITE_ID`, etc.), and unquoted `#`/space values.
- Outputs masked `netlify env:set KEY "<paste-value>" --secret --context <ctx>` commands without echoing raw secret strings.

---

## 5. Error Doctor, 2026 Scaffolder & Local/CI CLI Auditor (`scripts/cove-audit.mjs`)

Run Cove's full deterministic audit against any Netlify repo:

```bash
# Default human-readable audit of current directory
npm run audit

# Markdown summary for GitHub PRs or JSON for CI/agents
node scripts/cove-audit.mjs . --format markdown
node scripts/cove-audit.mjs /path/to/site --test-path /api/health --headers-path / --json

# Resolve deploy context inheritance or audit a local .env safely
node scripts/cove-audit.mjs . --context deploy-preview
node scripts/cove-audit.mjs --env .env --context production

# Diagnose a build/runtime log or probe a live HTTPS site
node scripts/cove-audit.mjs --diagnose "Task timed out after 10.01 seconds"
node scripts/cove-audit.mjs --check-url https://cove-netlify-bot.netlify.app/

# Apply safe deterministic netlify.toml fixes in place
node scripts/cove-audit.mjs . --fix
```

### Exit Codes
- `0` — Zero blocking errors (`toml.issues` has no `error` items and `index.html` passes viewport & `<img>` alt checks).
- `1` — One or more blocking errors detected.

### Checks Performed
1. `netlify.toml` lint score, grade, and secret scan
2. Redirect rule trace (`_redirects` in publish dir or root, falling back to `netlify.toml`)
3. Header security & caching grade (`_headers` in publish dir or root, falling back to `netlify.toml`)
4. Publish directory hygiene: `robots.txt` (with `Sitemap:`), `sitemap.xml`, `index.html` responsive viewport, JSON-LD `@graph`, OpenGraph tags, and non-empty `alt` attributes on all `<img>` elements.
