/**
 * Cove Deterministic Netlify Error Doctor & Framework Config Auditor.
 *
 * Pure zero-dependency ES module shared across the browser Workbench,
 * stateless /api/tools/* endpoints, scripts/cove-audit.mjs, and scripts/cove-mcp-server.mjs.
 */

const DIAGNOSTIC_RULES = [
  {
    id: "spa-404-refresh",
    title: "SPA client-side route returns 404 on page reload",
    category: "Routing",
    severity: "high",
    patterns: [
      /page not found/i,
      /looks like you.?ve followed a broken link/i,
      /404.*(refresh|reload|deep link|react router|vue router|spa)/i,
      /cannot get \/[a-z0-9/_-]+/i,
    ],
    cause: "Static hosting looks for an actual file at the requested path. Single-Page Apps (React, Vue, Svelte) need a rewrite rule so client-side routes fall back to /index.html.",
    fixSummary: "Add an SPA catch-all rewrite at the bottom of netlify.toml (after any /api/* proxy rules).",
    snippetLang: "toml",
    snippet: `[[redirects]]\n  from = "/*"\n  to = "/index.html"\n  status = 200`,
    docsUrl: "https://docs.netlify.com/manage/routing/redirects/rewrites-proxies/",
    studioPatch: "spa-fallback",
  },
  {
    id: "function-timeout",
    title: "Synchronous Netlify Function execution timeout",
    category: "Functions",
    severity: "high",
    patterns: [
      /task timed out after \d+(\.\d+)? seconds/i,
      /inactivity timeout/i,
      /504\s*(gateway timeout)?.*function/i,
      /function.*timed?\s*out/i,
    ],
    cause: "Standard synchronous Netlify Functions have short execution limits (10s default, up to 26s on eligible plans). Long LLM calls, video/PDF jobs, or slow third-party APIs exceed that window.",
    fixSummary: "Switch to a Background Function (`*-background.mjs`, up to 15 min), Async Workloads for durable multi-step retries, or Netlify Server for long-lived streaming/WebSockets.",
    snippetLang: "js",
    snippet: `// netlify/functions/process-job-background.mjs\nexport default async (req) => {\n  const payload = await req.json();\n  // Runs asynchronously for up to 15 minutes (returns 202 immediately)\n  console.log("Processing job", payload);\n};`,
    docsUrl: "https://docs.netlify.com/build/functions/background-functions/",
  },
  {
    id: "esm-cjs-mismatch",
    title: "ESM / CommonJS module format error in Netlify Functions",
    category: "Functions",
    severity: "high",
    patterns: [
      /ERR_REQUIRE_ESM/i,
      /Cannot use import statement outside a module/i,
      /require\(\) of ES Module/i,
      /SyntaxError: Unexpected token 'export'/i,
    ],
    cause: "A function or imported dependency uses ES Modules while the bundler or package context expects CommonJS.",
    fixSummary: "Set `node_bundler = \"esbuild\"` under `[functions]` in netlify.toml and use `.mjs` (or set `\"type\": \"module\"` in package.json).",
    snippetLang: "toml",
    snippet: `[functions]\n  node_bundler = "esbuild"`,
    docsUrl: "https://docs.netlify.com/build/functions/get-started/",
  },
  {
    id: "lambda-missing-file",
    title: "Runtime file missing inside bundled Function (ENOENT)",
    category: "Functions",
    severity: "high",
    patterns: [
      /ENOENT:\s*no such file or directory/i,
      /cannot find.*(template|knowledge|data|json|wasm|md).*function/i,
    ],
    cause: "esbuild bundles JS/TS imports automatically, but data files read via `fs.readFile` at runtime (Markdown, JSON, SQL, WASM, templates) are not included in the zip unless declared.",
    fixSummary: "Declare runtime assets under `[functions].included_files` in netlify.toml.",
    snippetLang: "toml",
    snippet: `[functions]\n  node_bundler = "esbuild"\n  included_files = ["knowledge/**", "templates/**"]`,
    docsUrl: "https://docs.netlify.com/build/configure-builds/file-based-configuration/#functions",
  },
  {
    id: "http2-hop-by-hop",
    title: "HTTP/2 protocol error or empty body over netlify dev --live",
    category: "Local Dev",
    severity: "medium",
    patterns: [
      /ERR_HTTP2_PROTOCOL_ERROR/i,
      /http\/2.*(keep-alive|transfer-encoding|empty body)/i,
      /hop-by-hop/i,
      /netlify\.live.*empty/i,
    ],
    cause: "HTTP/2 forbids HTTP/1.1 hop-by-hop headers (`Connection`, `Keep-Alive`, `Transfer-Encoding`). Forwarding raw Node HTTP/1.1 responses through the `.netlify.live` HTTP/2 edge causes empty bodies or protocol resets.",
    fixSummary: "Strip `connection`, `keep-alive`, and `transfer-encoding` headers and set an explicit `Content-Length` on non-SSE responses.",
    snippetLang: "js",
    snippet: `headers.delete("connection");\nheaders.delete("keep-alive");\nheaders.delete("transfer-encoding");\nheaders.set("content-length", String(buf.byteLength));`,
    docsUrl: "https://docs.netlify.com/api-and-cli-guides/cli-guides/get-started-with-cli/",
  },
  {
    id: "case-sensitive-import",
    title: "Case-sensitive Linux filesystem import failure",
    category: "Build",
    severity: "high",
    patterns: [
      /Module not found:.*Can't resolve/i,
      /Could not resolve "\.\/[^"]+"/i,
      /Rollup failed to resolve import/i,
      /Cannot find module '\.\//i,
    ],
    cause: "Netlify builds run on case-sensitive Linux containers. Imports that work on macOS/Windows (e.g. `./Header` vs `./header.jsx`) fail if casing differs or if an untracked file wasn't committed to Git.",
    fixSummary: "Match exact file casing in imports and verify Git tracks the filename with matching case (`git ls-files`).",
    snippetLang: "bash",
    snippet: `git ls-files | grep -i "componentname"\ngit mv src/header.jsx src/Header.jsx`,
    docsUrl: "https://docs.netlify.com/build/troubleshooting-tips/",
  },
  {
    id: "missing-publish-dir",
    title: "Publish directory does not exist after build",
    category: "Build",
    severity: "high",
    patterns: [
      /Deploy directory '[^']*' does not exist/i,
      /publish directory.*does not exist/i,
      /Build directory .* not found/i,
    ],
    cause: "The `[build].publish` directory in netlify.toml (or site UI settings) does not match the folder your build command actually outputs (for example `build` vs `dist` vs `public` vs `.next`).",
    fixSummary: "Verify your build script's output directory locally (`npm run build`) and set `[build].publish` to match.",
    snippetLang: "toml",
    snippet: `[build]\n  command = "npm run build"\n  publish = "dist"`,
    docsUrl: "https://docs.netlify.com/build/configure-builds/file-based-configuration/",
  },
  {
    id: "node-version-mismatch",
    title: "Node.js runtime version mismatch (EBADENGINE / syntax error)",
    category: "Build",
    severity: "high",
    patterns: [
      /EBADENGINE/i,
      /The engine "node" is incompatible/i,
      /Unsupported engine.*node/i,
      /requires Node\.?js\s*>=?\s*(18|20|22|24)/i,
    ],
    cause: "The Netlify build image is running an older Node.js version than required by your dependencies or syntax.",
    fixSummary: "Pin `NODE_VERSION` under `[build.environment]` in netlify.toml (or add a `.nvmrc` file).",
    snippetLang: "toml",
    snippet: `[build.environment]\n  NODE_VERSION = "22"`,
    docsUrl: "https://docs.netlify.com/build/configure-builds/manage-dependencies/#node-js-and-javascript",
  },
  {
    id: "secrets-scanning-blocked",
    title: "Netlify Secrets Scanner blocked the deploy",
    category: "Security",
    severity: "high",
    patterns: [
      /Secrets scanning found secrets in build/i,
      /SECRETS_SCAN_OMIT_KEYS/i,
      /Secret env var .* detected in build output/i,
    ],
    cause: "Netlify detected an environment variable value (such as an API key or public publishable key) inside the compiled build output or repository files.",
    fixSummary: "Never expose private secrets in client-side bundles (`VITE_*` / `NEXT_PUBLIC_*`). Move private calls into Netlify Functions. Only for intentionally public keys (like Stripe publishable keys), list them in `SECRETS_SCAN_OMIT_KEYS`.",
    snippetLang: "toml",
    snippet: `[build.environment]\n  # ONLY for intentionally public client values (never private secrets!)\n  SECRETS_SCAN_OMIT_KEYS = "PUBLIC_SITE_URL,NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY"`,
    docsUrl: "https://docs.netlify.com/build/environment-variables/secrets-controller/",
  },
  {
    id: "image-cdn-404",
    title: "Netlify Image CDN (/.netlify/images) returned 404",
    category: "Image CDN",
    severity: "medium",
    patterns: [
      /\/\.netlify\/images.*404/i,
      /remote_images/i,
      /image cdn.*(404|blocked|not allowed)/i,
    ],
    cause: "Netlify Image CDN returns 404 when query parameters are invalid OR when transforming a remote image URL whose domain is not allowed in `[images].remote_images`.",
    fixSummary: "Allowlist remote image URL regexes under `[images]` in netlify.toml and ensure `url=` is URL-encoded.",
    snippetLang: "toml",
    snippet: `[images]\n  remote_images = ["https://images\\\\.example\\\\.com/.*"]`,
    docsUrl: "https://docs.netlify.com/build/image-cdn/overview/",
  },
  {
    id: "ai-gateway-inactive",
    title: "Netlify AI Gateway environment variables not injected",
    category: "AI Gateway",
    severity: "medium",
    patterns: [
      /OPENAI_BASE_URL.*undefined/i,
      /NETLIFY_AI_GATEWAY.*(missing|undefined|not set)/i,
      /ai gateway.*(not active|not working|production deploy)/i,
    ],
    cause: "Netlify AI Gateway activates only on credit-based plans AFTER the linked project has completed at least one production deploy, and will not override keys you manually defined.",
    fixSummary: "Run `netlify deploy --prod` at least once, verify AI features are enabled on your team, and avoid hardcoding conflicting provider API keys unless intentional.",
    snippetLang: "bash",
    snippet: `netlify status\nnetlify deploy --prod`,
    docsUrl: "https://docs.netlify.com/build/ai-gateway/overview/",
  },
  {
    id: "forms-not-detected",
    title: "Netlify Forms submissions not captured or returning 404",
    category: "Forms",
    severity: "medium",
    patterns: [
      /form submission.*(not|never|404|missing)/i,
      /netlify forms.*(react|vue|spa|ajax|not detected)/i,
      /data-netlify/i,
    ],
    cause: "Netlify detects forms at deploy time by scanning static HTML files. Client-rendered JS forms (React/Vue/Next) are invisible unless a static HTML stub exists, and AJAX submissions require `form-name` in `application/x-www-form-urlencoded` body.",
    fixSummary: "Include a hidden static HTML form stub in `public/` and send `form-name` in your `POST /` payload.",
    snippetLang: "html",
    snippet: `<form name="contact" data-netlify="true" netlify-honeypot="bot-field" hidden>\n  <input type="text" name="name" />\n  <input type="email" name="email" />\n  <textarea name="message"></textarea>\n</form>`,
    docsUrl: "https://docs.netlify.com/manage/forms/setup/",
  },
  {
    id: "cors-preflight-failed",
    title: "CORS preflight blocked on Netlify Function endpoint",
    category: "Functions",
    severity: "medium",
    patterns: [
      /Access-Control-Allow-Origin/i,
      /CORS policy.*blocked/i,
      /Response to preflight request/i,
    ],
    cause: "Cross-origin browser requests send an `OPTIONS` preflight before `POST`/`PUT`. Functions must handle `req.method === 'OPTIONS'` and return `Access-Control-Allow-*` headers.",
    fixSummary: "Handle `OPTIONS` cleanly with status 204 and return explicit CORS headers on both preflight and actual responses.",
    snippetLang: "js",
    snippet: `const cors = {\n  "Access-Control-Allow-Origin": "https://your-origin.example",\n  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",\n  "Access-Control-Allow-Headers": "Content-Type, Authorization",\n};\nif (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });`,
    docsUrl: "https://docs.netlify.com/build/functions/overview/",
  },
  {
    id: "oom-exit-137",
    title: "Build container ran out of memory (Exit code 137 / Heap OOM)",
    category: "Build",
    severity: "high",
    patterns: [
      /JavaScript heap out of memory/i,
      /FATAL ERROR:.*Allocation failed/i,
      /exit code 137/i,
      /SIGKILL.*build/i,
    ],
    cause: "Large bundlers (Webpack, Next.js, Vite with massive source maps) exceeded Node's default V8 heap cap during `netlify build`.",
    fixSummary: "Increase Node's heap allocation via `NODE_OPTIONS` in `[build.environment]` and disable production source maps if not needed.",
    snippetLang: "toml",
    snippet: `[build.environment]\n  NODE_OPTIONS = "--max-old-space-size=4096"`,
    docsUrl: "https://docs.netlify.com/build/troubleshooting-tips/",
  },
  {
    id: "blobs-missing-env",
    title: "Netlify Blobs MissingBlobsEnvironmentError",
    category: "Blobs",
    severity: "medium",
    patterns: [
      /MissingBlobsEnvironmentError/i,
      /NETLIFY_BLOBS_CONTEXT/i,
      /blobs.*environment.*not configured/i,
    ],
    cause: "Netlify Blobs requires the Netlify runtime context (`netlify dev` locally or a deployed Function/Edge Function). Running `node server.js` or `vite` directly without `netlify dev` or `@netlify/vite-plugin` lacks the Blobs context.",
    fixSummary: "Run locally via `netlify dev` (or pass explicit `siteID` + `token` to `getStore()` only in external scripts).",
    snippetLang: "bash",
    snippet: `netlify link\nnetlify dev`,
    docsUrl: "https://docs.netlify.com/build/data-and-storage/netlify-blobs/",
  },
  {
    id: "ssl-tls-provisioning",
    title: "Custom domain HTTPS / Let's Encrypt certificate provisioning failed",
    category: "DNS/Domains",
    severity: "medium",
    patterns: [
      /We could not provision a Let.?s Encrypt certificate/i,
      /DNS verification failed/i,
      /CAA record/i,
      /SSL.*certificate.*(failed|pending|error)/i,
    ],
    cause: "Certificate issuance fails when DNS records still point elsewhere, a CAA record blocks `letsencrypt.org`, or an upstream proxy (such as Cloudflare orange-cloud) intercepts ACME HTTP-01 validation.",
    fixSummary: "Verify A/CNAME/NETLIFY records with `dig`, disable upstream proxy during issuance, and allow `letsencrypt.org` in any CAA record.",
    snippetLang: "bash",
    snippet: `dig +short yourdomain.com A\ndig +short www.yourdomain.com CNAME\ndig +short yourdomain.com CAA`,
    docsUrl: "https://docs.netlify.com/manage/domains/secure-domains-with-https/https-ssl/",
  },
  {
    id: "redirect-loop",
    title: "Too many redirects (ERR_TOO_MANY_REDIRECTS)",
    category: "Routing",
    severity: "high",
    patterns: [
      /ERR_TOO_MANY_REDIRECTS/i,
      /redirected you too many times/i,
      /redirect loop/i,
    ],
    cause: "A redirect rule points back to itself, conflicts between apex/www domains, or combines Cloudflare Flexible SSL with Netlify HTTPS enforcement.",
    fixSummary: "Test your rules in Cove's Redirect Simulator, ensure no rule has `from === to`, and if using Cloudflare in front of Netlify set SSL/TLS mode to Full (Strict).",
    snippetLang: "text",
    snippet: `# Example safe apex -> www redirect (non-looping)\nhttps://example.com/*  https://www.example.com/:splat  301!`,
    docsUrl: "https://docs.netlify.com/manage/routing/redirects/overview/",
  },
  {
    id: "database-migration-error",
    title: "Netlify Database connection or migration error",
    category: "Database",
    severity: "medium",
    patterns: [
      /NETLIFY_DATABASE_URL/i,
      /netlify database/i,
      /@netlify\/database.*(error|migration|connect)/i,
    ],
    cause: "Netlify Database provisions Postgres branches automatically per Deploy Preview, but local dev requires `netlify database init` / `netlify dev` so `NETLIFY_DATABASE_URL` is injected and migrations are applied.",
    fixSummary: "Inspect database status and apply pending migrations via the Netlify CLI.",
    snippetLang: "bash",
    snippet: `netlify database status\nnetlify database migrations apply`,
    docsUrl: "https://docs.netlify.com/build/data-and-storage/netlify-database/migrations/",
  },
];

/**
 * Deterministically diagnose a pasted Netlify build log, deploy error, or runtime stack trace.
 */
export function diagnoseNetlifyError(rawLog) {
  const input = String(rawLog || "").trim();
  if (!input) {
    return {
      matched: false,
      matches: [],
      summary: "Paste a Netlify build log, HTTP status error, or function stack trace to diagnose.",
    };
  }
  const matches = [];
  for (const rule of DIAGNOSTIC_RULES) {
    let hits = 0;
    for (const pat of rule.patterns) {
      if (pat.test(input)) hits += 1;
    }
    if (hits > 0) {
      matches.push({
        id: rule.id,
        title: rule.title,
        category: rule.category,
        severity: rule.severity,
        confidence: hits >= 2 ? "high" : "medium",
        cause: rule.cause,
        fixSummary: rule.fixSummary,
        snippetLang: rule.snippetLang,
        snippet: rule.snippet,
        docsUrl: rule.docsUrl,
        studioPatch: rule.studioPatch || null,
        hits,
      });
    }
  }
  matches.sort((a, b) => b.hits - a.hits || (a.severity === "high" ? -1 : 1));
  return {
    matched: matches.length > 0,
    count: matches.length,
    matches,
    summary: matches.length
      ? `Matched ${matches.length} known Netlify failure signature${matches.length === 1 ? "" : "s"}: ${matches[0].title}.`
      : "No known static signature matched — try Ask Cove or `/docs` with the exact error phrase.",
  };
}

/**
 * Detect web framework and Netlify-relevant build metadata from package.json contents.
 */
export function detectFrameworkFromPackageJson(pkg) {
  if (!pkg || typeof pkg !== "object") {
    return { id: "static", label: "Static HTML", isSsr: false, defaultPublish: "public", defaultCommand: "", notes: [] };
  }
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const has = (name) => Boolean(deps[name]);
  const notes = [];

  if (has("next")) {
    return {
      id: "nextjs",
      label: "Next.js",
      isSsr: true,
      defaultPublish: ".next",
      defaultCommand: "npm run build",
      notes: ["Netlify's Next.js runtime handles routing automatically — avoid manual `/* -> /index.html 200` SPA rewrites."],
    };
  }
  if (has("astro")) {
    const isSsr = has("@astrojs/netlify");
    return {
      id: "astro",
      label: isSsr ? "Astro (SSR / Hybrid)" : "Astro (Static)",
      isSsr,
      defaultPublish: "dist",
      defaultCommand: "npm run build",
      notes: isSsr ? ["Using @astrojs/netlify adapter for SSR/Edge routes."] : ["Static Astro output publishes from dist/."],
    };
  }
  if (has("nuxt") || has("nuxt3")) {
    return {
      id: "nuxt",
      label: "Nuxt",
      isSsr: true,
      defaultPublish: "dist",
      defaultCommand: "npm run build",
      notes: ["Nitro auto-detects Netlify deployment presets."],
    };
  }
  if (has("@sveltejs/kit")) {
    return {
      id: "sveltekit",
      label: "SvelteKit",
      isSsr: has("@sveltejs/adapter-netlify"),
      defaultPublish: "build",
      defaultCommand: "npm run build",
      notes: ["Use @sveltejs/adapter-netlify for serverless/edge SSR on Netlify."],
    };
  }
  if (has("@remix-run/node") || has("@react-router/dev")) {
    return {
      id: "remix",
      label: "Remix / React Router",
      isSsr: true,
      defaultPublish: "build/client",
      defaultCommand: "npm run build",
      notes: ["Use @netlify/remix-adapter or @netlify/vite-plugin for Netlify runtime integration."],
    };
  }
  if (has("vite")) {
    if (has("@netlify/vite-plugin")) notes.push("@netlify/vite-plugin detected (local Functions/Blobs/AI Gateway inside Vite).");
    return {
      id: "vite",
      label: "Vite SPA",
      isSsr: false,
      defaultPublish: "dist",
      defaultCommand: "npm run build",
      notes,
    };
  }
  if (has("@11ty/eleventy")) {
    return { id: "eleventy", label: "Eleventy (11ty)", isSsr: false, defaultPublish: "_site", defaultCommand: "npx @11ty/eleventy", notes: [] };
  }
  if (has("@netlify/server")) {
    notes.push("Uses @netlify/server long-running Node.js server primitive.");
    return { id: "netlify-server", label: "Netlify Server App", isSsr: true, defaultPublish: "public", defaultCommand: "", notes };
  }
  return { id: "static", label: "Static / Custom Node", isSsr: false, defaultPublish: "public", defaultCommand: "", notes: [] };
}

/**
 * Format a Cove audit report into crisp Markdown for GitHub PR comments or issues.
 */
export function formatAuditMarkdown(report) {
  const lines = [
    `## Cove Netlify Audit — ${report.ok ? "PASS" : "FAIL"}`,
    "",
    `| Check | Result | Details |`,
    `| --- | --- | --- |`,
    `| \`netlify.toml\` | **Grade ${report.toml.grade}** (${report.toml.score}/100) | publish=\`${report.toml.summary?.publish || "(none)"}\`, ${report.toml.summary?.redirectCount ?? 0} redirect(s), ${report.toml.summary?.headerCount ?? 0} header block(s) |`,
    `| Headers (\`${report.headers.requestPath}\`) | **Grade ${report.headers.grade}** (${report.headers.score}/100) | ${Object.keys(report.headers.effectiveHeaders || {}).length} effective header(s) |`,
    `| Redirects (\`${report.redirects.requestPath}\`) | ${report.redirects.matched ? `MATCH L${report.redirects.winner.rule.lineNo}` : "Static lookup"} | ${report.redirects.matched ? `\`${report.redirects.winner.target}\` (${report.redirects.winner.rule.status}${report.redirects.winner.rule.force ? "!" : ""})` : "No rule matched"} |`,
  ];
  if (report.framework?.label) {
    lines.push(`| Framework | ${report.framework.label} | ${report.framework.isSsr ? "SSR / Server runtime" : "Static / SPA"} |`);
  }
  if (report.toml.issues?.length) {
    lines.push("", "### netlify.toml Findings");
    for (const i of report.toml.issues) {
      lines.push(`- **[${i.level.toUpperCase()}]** \`${i.code}\`: ${i.msg}`);
    }
  }
  const failedPublish = (report.publish?.checks || []).filter((c) => !c.ok);
  if (failedPublish.length) {
    lines.push("", "### Publish Hygiene Advisories");
    for (const c of failedPublish) {
      lines.push(`- **[${c.level.toUpperCase()}]** \`${c.id}\`: ${c.msg}`);
    }
  }
  lines.push("", "_Generated deterministically by Cove (`scripts/cove-audit.mjs`)._");
  return `${lines.join("\n")}\n`;
}

export const DIAGNOSTIC_CATALOG = DIAGNOSTIC_RULES.map((r) => ({
  id: r.id,
  title: r.title,
  category: r.category,
  severity: r.severity,
}));
