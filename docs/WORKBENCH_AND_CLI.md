# Cove Workbench & CLI Auditor Specification

Cove's deterministic tooling engine lives in [`public/tools-engine.js`](../public/tools-engine.js). It runs identically in:
- The interactive browser Workbench (`#workbench`)
- The stateless HTTP routes (`/api/tools/*`)
- The local & CI repository auditor (`scripts/cove-audit.mjs`)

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

### Deterministic Auto-Fix (`autoFixNetlifyToml`)
Safely repairs:
1. Missing `[build].publish` → inserts `publish = "dist"`
2. Shadowed catch-all redirect → moves unconditional `from = "/*"` `[[redirects]]` block to the end
3. Missing `[[headers]]` → appends baseline `X-Frame-Options`, `X-Content-Type-Options`, and `Referrer-Policy` rules for `/*`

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

## 3. Headers & Security Inspector

- Parses `_headers` or `[[headers]]` TOML blocks and merges every matching path block top-to-bottom for the target route.
- Checks:
  - `X-Frame-Options` (or `Content-Security-Policy` with `frame-ancestors`) (-18)
  - `X-Content-Type-Options: nosniff` (-18)
  - `Referrer-Policy` (-14)
  - `Permissions-Policy` (-8, advisory)
  - `Content-Security-Policy` (-10, advisory)
  - Cache-Control anti-pattern check: penalizes (-18) if non-asset HTML/API routes receive `immutable` caching; warns if `/assets/*` files have no `Cache-Control`.

---

## 4. Local & CI CLI Auditor (`scripts/cove-audit.mjs`)

Run Cove's full deterministic audit against any Netlify repo:

```bash
# Default human-readable audit of current directory
npm run audit

# Custom target directory + paths + JSON output for CI or coding agents
node scripts/cove-audit.mjs /path/to/site \
  --test-path /api/health \
  --headers-path /index.html \
  --json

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
