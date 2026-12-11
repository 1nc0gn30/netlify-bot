import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CACHE_PRESETS,
  DIAGNOSTIC_CATALOG,
  SCAFFOLD_TEMPLATES,
  auditEnvFile,
  autoFixNetlifyToml,
  buildNetlifyCacheHeaders,
  buildOptimalTomlFromPackageJson,
  convertHeadersToToml,
  convertTomlHeadersToFile,
  detectFrameworkFromPackageJson,
  diagnoseNetlifyError,
  explainCronSchedule,
  extractSplitFiles,
  formatAuditMarkdown,
  generateDnsBlueprint,
  generateScaffold,
  resolveContextConfig,
  simulateRedirectsBatch,
} from "../public/tools-engine.js";
import { handleRequest } from "../netlify/server/lib/app.js";
import { probeLiveUrl } from "../netlify/server/lib/url-probe.js";
import { inspectNetlifyDns, validatePublicDomain } from "../netlify/server/lib/dns-probe.js";
import coveFunctionHandler from "../netlify/functions/cove.js";
import { dispatchMcpRequest } from "../scripts/cove-mcp-server.mjs";

test("Error Doctor: diagnoses all major Netlify failure categories accurately", () => {
  assert.ok(DIAGNOSTIC_CATALOG.length >= 18);
  const cases = [
    ["Page Not Found — Looks like you've followed a broken link", "spa-404-refresh"],
    ["Task timed out after 10.01 seconds", "function-timeout"],
    ["ERR_REQUIRE_ESM: Cannot use import statement outside a module", "esm-cjs-mismatch"],
    ["ENOENT: no such file or directory, open '/var/task/knowledge/netlify-ai.md'", "lambda-missing-file"],
    ["net::ERR_HTTP2_PROTOCOL_ERROR on netlify.live", "http2-hop-by-hop"],
    ["Module not found: Error: Can't resolve './Header'", "case-sensitive-import"],
    ["Deploy directory 'dist' does not exist", "missing-publish-dir"],
    ["npm warn EBADENGINE Unsupported engine node >=22", "node-version-mismatch"],
    ["Secrets scanning found secrets in build output", "secrets-scanning-blocked"],
    ["/.netlify/images?url=https://img.example.com/a.jpg returned 404", "image-cdn-404"],
    ["OPENAI_BASE_URL is undefined in Netlify Function", "ai-gateway-inactive"],
    ["Netlify Forms submission 404 in React SPA data-netlify", "forms-not-detected"],
    ["CORS policy blocked: missing Access-Control-Allow-Origin", "cors-preflight-failed"],
    ["FATAL ERROR: JavaScript heap out of memory (exit code 137)", "oom-exit-137"],
    ["MissingBlobsEnvironmentError: NETLIFY_BLOBS_CONTEXT missing", "blobs-missing-env"],
    ["We could not provision a Let's Encrypt certificate due to CAA record", "ssl-tls-provisioning"],
    ["ERR_TOO_MANY_REDIRECTS redirect loop", "redirect-loop"],
    ["@netlify/database migration failed with NETLIFY_DATABASE_URL", "database-migration-error"],
  ];

  for (const [sample, expectedId] of cases) {
    const res = diagnoseNetlifyError(sample);
    assert.equal(res.matched, true, `expected match for ${expectedId}`);
    assert.ok(
      res.matches.some((m) => m.id === expectedId),
      `expected ${expectedId} in matches for "${sample}", got ${res.matches.map((m) => m.id).join(",")}`,
    );
  }

  const none = diagnoseNetlifyError("completely unrelated banana smoothie recipe");
  assert.equal(none.matched, false);
});

test("2026 Scaffolder: generates valid JS and TS output for all 10 Netlify primitives", () => {
  assert.equal(SCAFFOLD_TEMPLATES.length, 10);
  for (const tpl of SCAFFOLD_TEMPLATES) {
    for (const lang of ["js", "ts"]) {
      const out = generateScaffold(tpl.id, { name: "my-demo", route: "/api/demo", lang });
      assert.equal(out.id, tpl.id);
      assert.ok(out.filename.length > 5, `${tpl.id} filename missing`);
      assert.ok(out.code.length > 80, `${tpl.id} code too short`);
      assert.ok(out.docsUrl.startsWith("https://docs.netlify.com/"), `${tpl.id} docsUrl missing`);
    }
  }
  const tsFn = generateScaffold("function-v2", { name: "users", route: "/api/users", lang: "ts" });
  assert.equal(tsFn.filename, "netlify/functions/users.ts");
  assert.match(tsFn.code, /import type \{ Config, Context \} from "@netlify\/functions"/);
  assert.match(tsFn.code, /path: "\/api\/users"/);

  const bg = generateScaffold("background-fn", { name: "sync", lang: "js" });
  assert.equal(bg.filename, "netlify/functions/sync-background.mjs");
});

test("Framework Detector & Markdown Audit Formatter identify major frameworks cleanly", () => {
  assert.equal(detectFrameworkFromPackageJson({ dependencies: { next: "15.0.0" } }).id, "nextjs");
  assert.equal(detectFrameworkFromPackageJson({ dependencies: { astro: "5.0.0", "@astrojs/netlify": "6.0.0" } }).isSsr, true);
  assert.equal(detectFrameworkFromPackageJson({ dependencies: { astro: "5.0.0" } }).isSsr, false);
  assert.equal(detectFrameworkFromPackageJson({ devDependencies: { vite: "6.0.0", "@netlify/vite-plugin": "1.0.0" } }).id, "vite");
  assert.equal(detectFrameworkFromPackageJson({ dependencies: { "@netlify/server": "0.1.6" } }).id, "netlify-server");
  assert.equal(detectFrameworkFromPackageJson(null).id, "static");

  const md = formatAuditMarkdown({
    ok: true,
    framework: { label: "Vite SPA", isSsr: false },
    toml: { grade: "A+", score: 100, summary: { publish: "dist", redirectCount: 1, headerCount: 2 }, issues: [] },
    headers: { requestPath: "/", grade: "A", score: 90, effectiveHeaders: { "X-Frame-Options": "SAMEORIGIN" } },
    redirects: { requestPath: "/api/ping", matched: true, winner: { rule: { lineNo: 1, status: 200, force: false }, target: "/index.html" } },
    publish: { checks: [] },
  });
  assert.match(md, /## Cove Netlify Audit — PASS/);
  assert.match(md, /Grade A\+/);
  assert.match(md, /Vite SPA/);
});

test("Batch Redirect Simulator handles Language, Role, Country, and multi-path matrix", () => {
  const rules = `
/admin/*  /admin-app/:splat  200!  Role=admin
/docs  /es/docs  302  Language=es
/api/*  /.netlify/functions/:splat  200
/*  /index.html  200
`;
  const batch = simulateRedirectsBatch(rules, ["/admin/panel", "/docs", "/api/ping", "/about"], {
    role: "admin",
    language: "es",
  });
  assert.equal(batch.total, 4);
  assert.equal(batch.matchedCount, 4);
  assert.equal(batch.rows[0].target, "/admin-app/panel");
  assert.equal(batch.rows[1].target, "/es/docs");
  assert.equal(batch.rows[2].target, "/.netlify/functions/ping");
  assert.equal(batch.rows[3].target, "/index.html");
});

test("HTTP APIs: /api/tools/diagnose, /api/tools/scaffold, and batch /api/tools/simulate-redirects", async () => {
  const diagRes = await handleRequest(new Request("http://127.0.0.1:8971/api/tools/diagnose", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ log: "MissingBlobsEnvironmentError in local dev" }),
  }));
  assert.equal(diagRes.status, 200);
  const diagData = await diagRes.json();
  assert.equal(diagData.matched, true);
  assert.equal(diagData.matches[0].id, "blobs-missing-env");

  const scafListRes = await handleRequest(new Request("http://127.0.0.1:8971/api/tools/scaffold"));
  assert.equal(scafListRes.status, 200);
  const scafList = await scafListRes.json();
  assert.equal(scafList.templates.length, 10);

  const scafPostRes = await handleRequest(new Request("http://127.0.0.1:8971/api/tools/scaffold", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ template: "ai-gateway-fn", name: "ask", route: "/api/ask", lang: "ts" }),
  }));
  assert.equal(scafPostRes.status, 200);
  const scafData = await scafPostRes.json();
  assert.equal(scafData.filename, "netlify/functions/ask.ts");
  assert.match(scafData.code, /OPENAI_BASE_URL/);

  const batchRes = await handleRequest(new Request("http://127.0.0.1:8971/api/tools/simulate-redirects", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      rules: "/api/* /.netlify/functions/:splat 200\n/* /index.html 200",
      paths: ["/api/a", "/home"],
    }),
  }));
  assert.equal(batchRes.status, 200);
  const batchData = await batchRes.json();
  assert.equal(batchData.batch.total, 2);
  assert.equal(batchData.batch.rows[0].target, "/.netlify/functions/a");
});

test("Live Discovery Probe checks /robots.txt, /sitemap.xml, and /llms.txt alongside headers", async () => {
  const report = await probeLiveUrl("https://cove-netlify-bot.netlify.app/", {
    checkDiscovery: true,
    lookupImpl: async () => [{ address: "75.2.60.5", family: 4 }],
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith("/robots.txt") || u.endsWith("/sitemap.xml") || u.endsWith("/llms.txt")) {
        return new Response(null, { status: 200 });
      }
      return new Response(null, {
        status: 200,
        headers: {
          server: "Netlify",
          "x-frame-options": "SAMEORIGIN",
          "x-content-type-options": "nosniff",
          "referrer-policy": "strict-origin-when-cross-origin",
        },
      });
    },
  });
  assert.equal(report.ok, true);
  assert.equal(report.discovery.robotsTxt.ok, true);
  assert.equal(report.discovery.sitemapXml.ok, true);
  assert.equal(report.discovery.llmsTxt.ok, true);
});

test("MCP Server exposes 14 tools + 2 live knowledge resources cleanly", async () => {
  const init = await dispatchMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.ok(init.result.capabilities.tools);
  assert.ok(init.result.capabilities.resources);

  const tools = (await dispatchMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" })).result.tools;
  assert.equal(tools.length, 14);
  assert.ok(tools.some((t) => t.name === "cove_diagnose_error"));
  assert.ok(tools.some((t) => t.name === "cove_scaffold_code"));
  assert.ok(tools.some((t) => t.name === "cove_check_live_url"));
  assert.ok(tools.some((t) => t.name === "cove_detect_framework"));
  assert.ok(tools.some((t) => t.name === "cove_explain_cron"));
  assert.ok(tools.some((t) => t.name === "cove_check_dns"));

  const resources = (await dispatchMcpRequest({ jsonrpc: "2.0", id: 3, method: "resources/list" })).result.resources;
  assert.equal(resources.length, 2);

  const guideRes = await dispatchMcpRequest({
    jsonrpc: "2.0",
    id: 4,
    method: "resources/read",
    params: { uri: "cove://knowledge/netlify-ai.md" },
  });
  assert.match(guideRes.result.contents[0].text, /Community Netlify AI Guide/);

  const diagCall = await dispatchMcpRequest({
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: { name: "cove_diagnose_error", arguments: { log: "Task timed out after 10 seconds" } },
  });
  const diagParsed = JSON.parse(diagCall.result.content[0].text);
  assert.equal(diagParsed.matches[0].id, "function-timeout");

  const scafCall = await dispatchMcpRequest({
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: { name: "cove_scaffold_code", arguments: { template: "blobs-store", name: "kv", lang: "js" } },
  });
  const scafParsed = JSON.parse(scafCall.result.content[0].text);
  assert.match(scafParsed.code, /@netlify\/blobs/);
});

test("CLI auditor supports --format markdown and --diagnose flags", () => {
  const script = resolve(process.cwd(), "scripts/cove-audit.mjs");
  const md = execFileSync(process.execPath, [script, ".", "--format", "markdown"], { encoding: "utf8" });
  assert.match(md, /## Cove Netlify Audit — PASS/);
  assert.match(md, /Netlify Server App/);

  const diagOut = execFileSync(process.execPath, [script, "--diagnose", "JavaScript heap out of memory", "--json"], { encoding: "utf8" });
  const diag = JSON.parse(diagOut);
  assert.equal(diag.matched, true);
  assert.equal(diag.matches[0].id, "oom-exit-137");
});

test("Deploy Context Cascade resolves [build] + [context.*] overrides and extracts split files", () => {
  const sampleToml = `[build]
  command = "npm run build"
  publish = "dist"

[build.environment]
  NODE_VERSION = "22"
  API_ORIGIN = "https://api.prod.example"

[context.deploy-preview]
  command = "npm run build:preview"

[context.deploy-preview.environment]
  API_ORIGIN = "https://api.staging.example"
  ROBOTS_POLICY = "noindex"

[[redirects]]
  from = "/api/*"
  to = "/.netlify/functions/:splat"
  status = 200

[[headers]]
  for = "/*"
  [headers.values]
    X-Frame-Options = "SAMEORIGIN"
`;

  const prod = resolveContextConfig(sampleToml, "production");
  assert.equal(prod.build.command, "npm run build");
  assert.equal(prod.buildSources.command, "build");
  assert.equal(prod.environment.API_ORIGIN, "https://api.prod.example");
  assert.equal(prod.environment.ROBOTS_POLICY, undefined);

  const preview = resolveContextConfig(sampleToml, "deploy-preview");
  assert.equal(preview.hasExplicitContext, true);
  assert.equal(preview.build.command, "npm run build:preview");
  assert.equal(preview.buildSources.command, "context.deploy-preview");
  assert.equal(preview.environment.API_ORIGIN, "https://api.staging.example");
  assert.equal(preview.environment.ROBOTS_POLICY, "noindex");
  assert.ok(preview.overriddenBuildKeys.includes("command"));
  assert.ok(preview.overriddenEnvKeys.includes("API_ORIGIN"));

  const split = extractSplitFiles(sampleToml);
  assert.equal(split.redirectCount, 1);
  assert.equal(split.headerCount, 1);
  assert.match(split.redirectsText, /\/api\/\*\s+\/\.netlify\/functions\/:splat\s+200/);
  assert.match(split.headersText, /X-Frame-Options: SAMEORIGIN/);

  const roundTripToml = convertHeadersToToml(split.headersText);
  assert.match(roundTripToml, /\[\[headers\]\]/);
  assert.match(convertTomlHeadersToFile(roundTripToml), /X-Frame-Options: SAMEORIGIN/);
});

test("2026 Edge Cache & Purge Builder generates valid Durable Cache, Cache-Tag, Vary & warnings", () => {
  assert.ok(CACHE_PRESETS.length >= 5);
  const durable = buildNetlifyCacheHeaders({
    route: "/blog/*",
    browserMaxAge: 0,
    cdnMaxAge: 3600,
    swr: 86400,
    durable: true,
    cacheTags: "blog, posts",
    varyQuery: "page,sort",
    varyCountry: "us,gb",
  });
  assert.equal(durable.headers["Cache-Control"], "public, max-age=0, must-revalidate");
  assert.equal(durable.headers["Netlify-CDN-Cache-Control"], "public, durable, s-maxage=3600, stale-while-revalidate=86400");
  assert.equal(durable.headers["Cache-Tag"], "blog,posts");
  assert.equal(durable.headers["Netlify-Vary"], "query=page|sort,country=us|gb");
  assert.match(durable.purgeCode, /purgeCache\(\{/);
  assert.equal(durable.warnings.length, 0);

  const risky = buildNetlifyCacheHeaders({ route: "/pricing", browserMaxAge: 3600, immutable: true });
  assert.ok(risky.warnings.length >= 2);

  const priv = buildNetlifyCacheHeaders({ route: "/api/account", privateNoStore: true, durable: true });
  assert.equal(priv.headers["Cache-Control"], "private, no-store, max-age=0");
  assert.equal(priv.headers["Netlify-CDN-Cache-Control"], "no-store");
  assert.ok(priv.warnings.some((w) => /durable/i.test(w)));
});

test(".env Auditor detects client-exposed secrets, duplicates, reserved vars & never echoes raw values", () => {
  const syntheticSecret = ["sk", "proj", "9".repeat(28)].join("-");
  const sampleEnv = [
    "VITE_SITE_NAME=Cove",
    `VITE_STRIPE_SECRET_KEY=${syntheticSecret}`,
    `OPENAI_API_KEY=${syntheticSecret}`,
    "CONTEXT=production",
    "NODE_ENV=production",
    "NODE_ENV=staging",
  ].join("\n");

  const report = auditEnvFile(sampleEnv, { context: "production" });
  assert.equal(report.ok, false);
  assert.ok(report.issues.some((i) => i.code === "CLIENT_EXPOSED_SECRET" && i.key === "VITE_STRIPE_SECRET_KEY"));
  assert.ok(report.issues.some((i) => i.code === "RESERVED_NETLIFY_VAR" && i.key === "CONTEXT"));
  assert.ok(report.issues.some((i) => i.code === "DUPLICATE_KEY" && i.key === "NODE_ENV"));
  assert.equal(report.omitKeysHint, 'SECRETS_SCAN_OMIT_KEYS = "VITE_SITE_NAME"');
  // Security invariant: raw secret must NEVER appear anywhere in JSON report or CLI commands
  const serialized = JSON.stringify(report);
  assert.equal(serialized.includes(syntheticSecret), false, "Raw secret leaked into audit output!");
  assert.ok(report.cliCommands.some((c) => c.includes("netlify env:set OPENAI_API_KEY") && c.includes("--secret")));
  assert.equal(report.cliCommands.some((c) => c.includes("CONTEXT")), false);
});

test("HTTP APIs, CLI flags & MCP Server support resolve-context, cache-headers, and audit-env", async () => {
  const ctxRes = await handleRequest(new Request("http://127.0.0.1:8971/api/tools/resolve-context", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      toml: '[build]\n  publish = "dist"\n[context.deploy-preview.environment]\n  ROBOTS_POLICY = "noindex"\n',
      context: "deploy-preview",
      includeSplit: true,
    }),
  }));
  assert.equal(ctxRes.status, 200);
  const ctxData = await ctxRes.json();
  assert.equal(ctxData.environment.ROBOTS_POLICY, "noindex");
  assert.equal(ctxData.split.redirectCount, 0);

  const cacheRes = await handleRequest(new Request("http://127.0.0.1:8971/api/tools/cache-headers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ route: "/api/items/*", cdnMaxAge: 600, durable: true, cacheTags: "items" }),
  }));
  assert.equal(cacheRes.status, 200);
  const cacheData = await cacheRes.json();
  assert.match(cacheData.headers["Netlify-CDN-Cache-Control"], /durable/);

  const envRes = await handleRequest(new Request("http://127.0.0.1:8971/api/tools/audit-env", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ env: "VITE_PUBLIC_URL=https://example.com\nAPI_SECRET=demo_value\n", context: "production" }),
  }));
  assert.equal(envRes.status, 200);
  const envData = await envRes.json();
  assert.equal(envData.ok, true);
  assert.equal(envData.secretVarsCount, 1);

  // MCP tool calls for the 3 new tools
  const mcpCtx = await dispatchMcpRequest({
    jsonrpc: "2.0",
    id: 11,
    method: "tools/call",
    params: { name: "cove_resolve_context", arguments: { toml: '[build]\n  publish = "public"\n', context: "production" } },
  });
  assert.equal(JSON.parse(mcpCtx.result.content[0].text).build.publish, "public");

  const mcpCache = await dispatchMcpRequest({
    jsonrpc: "2.0",
    id: 12,
    method: "tools/call",
    params: { name: "cove_build_cache_headers", arguments: { route: "/blog/*", durable: true, cacheTags: "blog" } },
  });
  assert.equal(JSON.parse(mcpCache.result.content[0].text).headers["Cache-Tag"], "blog");

  const mcpEnv = await dispatchMcpRequest({
    jsonrpc: "2.0",
    id: 13,
    method: "tools/call",
    params: { name: "cove_audit_env", arguments: { env: "NEXT_PUBLIC_DB_PASSWORD=oops\n" } },
  });
  assert.equal(JSON.parse(mcpEnv.result.content[0].text).ok, false);

  // CLI flags --context and --env
  const script = resolve(process.cwd(), "scripts/cove-audit.mjs");
  const cliCtx = JSON.parse(execFileSync(process.execPath, [script, ".", "--context", "production", "--json"], { encoding: "utf8" }));
  assert.equal(cliCtx.build.publish, "public");

  const tmpEnvPath = join(tmpdir(), `cove-test-${Date.now()}.env`);
  writeFileSync(tmpEnvPath, "VITE_APP_NAME=Cove\nSERVER_SECRET=demo_val\n", "utf8");
  try {
    const cliEnv = JSON.parse(execFileSync(process.execPath, [script, "--env", tmpEnvPath, "--json"], { encoding: "utf8" }));
    assert.equal(cliEnv.ok, true);
    assert.equal(cliEnv.secretVarsCount, 1);
  } finally {
    unlinkSync(tmpEnvPath);
  }
});

test("Framework Auto-Generator builds SSR-safe netlify.toml from package.json and Auto-Fix repairs EOL Node + bundler", () => {
  const nextPkg = JSON.stringify({ dependencies: { next: "15.1.0", react: "19.0.0" }, scripts: { build: "next build" } });
  const nextOut = buildOptimalTomlFromPackageJson(nextPkg);
  assert.equal(nextOut.ok, true);
  assert.equal(nextOut.framework.id, "nextjs");
  assert.equal(nextOut.lint.grade, "A+");
  assert.equal(nextOut.toml.includes('to = "/index.html"'), false, "Next.js SSR must not emit SPA catch-all rewrite");

  const vitePkg = JSON.stringify({ devDependencies: { vite: "6.0.0" }, scripts: { build: "vite build" } });
  const viteOut = buildOptimalTomlFromPackageJson(vitePkg);
  assert.equal(viteOut.framework.id, "vite");
  assert.match(viteOut.toml, /to = "\/index\.html"/);

  assert.equal(buildOptimalTomlFromPackageJson("{bad json").ok, false);

  const legacyBroken = `[build]
  command = "npm run build"
[build.environment]
  NODE_VERSION = "16"
[functions]
  node_bundler = "webpack"
[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200
[[redirects]]
  from = "/api/*"
  to = "/.netlify/functions/:splat"
  status = 200
`;
  const repaired = autoFixNetlifyToml(legacyBroken);
  assert.equal(repaired.lint.grade, "A+");
  assert.equal(repaired.lint.score, 100);
  assert.match(repaired.fixed, /NODE_VERSION = "22"/);
  assert.match(repaired.fixed, /node_bundler = "esbuild"/);
});

test("UTC Cron Explainer validates schedules, handles aliases, rejects 6-field crons, and computes next 5 UTC runs", () => {
  const fixedNow = new Date("2026-06-01T00:05:00.000Z");
  const every6 = explainCronSchedule("0 */6 * * *", { now: fixedNow, count: 5 });
  assert.equal(every6.ok, true);
  assert.match(every6.description, /Every 6 hours/i);
  assert.equal(every6.nextRuns.length, 5);
  assert.equal(every6.nextRuns[0], "2026-06-01T06:00:00.000Z");
  assert.equal(every6.nextRuns[1], "2026-06-01T12:00:00.000Z");

  const daily = explainCronSchedule("@daily", { now: fixedNow, count: 3 });
  assert.equal(daily.ok, true);
  assert.equal(daily.nextRuns[0], "2026-06-02T00:00:00.000Z");

  const everyMin = explainCronSchedule("* * * * *", { now: fixedNow, count: 2 });
  assert.equal(everyMin.ok, true);
  assert.ok(everyMin.warnings.length >= 1);

  assert.equal(explainCronSchedule("*/10 * * * * *").ok, false);
  assert.equal(explainCronSchedule("99 * * * *").ok, false);

  const script = resolve(process.cwd(), "scripts/cove-audit.mjs");
  const cliCron = JSON.parse(execFileSync(process.execPath, [script, "--cron", "0 */6 * * *", "--json"], { encoding: "utf8" }));
  assert.equal(cliCron.ok, true);
  assert.equal(cliCron.nextRuns.length, 5);
});

test("Custom Domain DNS & SSL/CAA Inspector validates hostnames, detects Netlify LB/NS1, and catches CAA & conflicting A traps", async () => {
  for (const bad of ["localhost", "127.0.0.1", "printer.local", "not a domain"]) {
    assert.throws(() => validatePublicDomain(bad));
  }

  const blueprint = generateDnsBlueprint({ domain: "www.example.com", siteSlug: "cove-site", useNetlifyDns: false });
  assert.equal(blueprint.domain, "example.com");
  assert.ok(blueprint.records.some((r) => r.type === "A" && r.value.includes("75.2.60.5")));

  const goodDns = await inspectNetlifyDns("example.com", {
    dnsImpl: {
      resolve4: async () => ["75.2.60.5"],
      resolve6: async () => [],
      resolveCname: async (h) => (h.startsWith("www.") ? ["cove-site.netlify.app"] : []),
      resolveNs: async () => ["dns1.p01.nsone.net"],
      resolveCaa: async () => [{ critical: 0, issue: "letsencrypt.org" }],
    },
  });
  assert.equal(goodDns.ok, true);
  assert.equal(goodDns.isNetlifyDomain, true);
  assert.equal(goodDns.usesNetlifyDns, true);
  assert.equal(goodDns.allowsLetsEncrypt, true);

  const blockedCaa = await inspectNetlifyDns("broken.example.com", {
    dnsImpl: {
      resolve4: async () => ["75.2.60.5", "198.51.100.22"],
      resolve6: async () => [],
      resolveCname: async () => [],
      resolveNs: async () => ["ns1.external.example"],
      resolveCaa: async () => [{ critical: 0, issue: "digicert.com" }],
    },
  });
  assert.equal(blockedCaa.ok, false);
  assert.equal(blockedCaa.allowsLetsEncrypt, false);
  assert.ok(blockedCaa.checks.some((c) => c.id === "conflicting-a" && c.level === "error"));
  assert.ok(blockedCaa.checks.some((c) => c.id === "ssl-caa" && c.level === "error"));
});

test("Netlify Function Gateway (netlify/functions/cove.js) has full route parity, Content-Length & zero hop-by-hop headers", async () => {
  const routes = [
    ["GET", "/api/health", null],
    ["GET", "/api/knowledge?q=ai+gateway&limit=3", null],
    ["GET", "/netlify-ai.md", null],
    ["POST", "/api/tools/lint-toml", { toml: '[build]\n  publish = "public"\n' }],
    ["POST", "/api/tools/resolve-context", { toml: '[build]\n  publish = "public"\n', context: "production" }],
    ["POST", "/api/tools/cache-headers", { route: "/blog/*", durable: true }],
    ["POST", "/api/tools/audit-env", { env: "VITE_TITLE=Cove\n" }],
    ["POST", "/api/tools/detect-framework", { packageJson: '{"dependencies":{"astro":"5.0.0"}}' }],
    ["POST", "/api/tools/explain-cron", { expression: "@hourly" }],
    ["POST", "/api/tools/diagnose", { log: "Task timed out after 10 seconds" }],
    ["POST", "/api/tools/scaffold", { template: "scheduled-fn", name: "cleanup", route: "0 */6 * * *", lang: "ts" }],
  ];

  for (const [method, path, body] of routes) {
    const req = new Request(`https://cove-netlify-bot.netlify.app${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const res = await coveFunctionHandler(req);
    assert.equal(res.status, 200, `cove.js failed on ${method} ${path}`);
    assert.ok(Number(res.headers.get("content-length")) > 0, `missing content-length on ${path}`);
    assert.equal(res.headers.get("keep-alive"), null, `hop-by-hop keep-alive leaked on ${path}`);
    assert.equal(res.headers.get("transfer-encoding"), null, `hop-by-hop transfer-encoding leaked on ${path}`);
  }

  // Also test MCP tools for detect_framework and explain_cron
  const mcpFw = await dispatchMcpRequest({
    jsonrpc: "2.0",
    id: 21,
    method: "tools/call",
    params: { name: "cove_detect_framework", arguments: { packageJson: '{"dependencies":{"next":"15.0.0"}}' } },
  });
  assert.equal(JSON.parse(mcpFw.result.content[0].text).framework.id, "nextjs");

  const mcpCron = await dispatchMcpRequest({
    jsonrpc: "2.0",
    id: 22,
    method: "tools/call",
    params: { name: "cove_explain_cron", arguments: { expression: "@daily" } },
  });
  assert.equal(JSON.parse(mcpCron.result.content[0].text).ok, true);
});
