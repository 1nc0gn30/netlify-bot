import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import {
  autoFixNetlifyToml,
  buildImageCdnUrl,
  convertRedirectsToToml,
  convertTomlRedirectsToFile,
  generateNetlifyToml,
  inspectHeaders,
  lintNetlifyToml,
  parseNetlifyToml,
  simulateRedirects,
} from "../public/tools-engine.js";
import { buildPromptKnowledge, searchKnowledge } from "../netlify/server/lib/knowledge.js";
import { handleRequest } from "../netlify/server/lib/app.js";
import { NetlifyAiGatewayProvider, detectNetlifyRuntime } from "../netlify/server/lib/ai-gateway.js";
import { isPrivateIp, probeLiveUrl, validatePublicHttpsUrl } from "../netlify/server/lib/url-probe.js";
import { dispatchMcpRequest } from "../scripts/cove-mcp-server.mjs";

test("tools-engine: parseNetlifyToml and lintNetlifyToml score clean config as A+", () => {
  const raw = generateNetlifyToml({
    publish: "dist",
    command: "npm run build",
    node: "22",
    functions: "netlify/functions",
    apiProxy: true,
    spa: true,
    headers: true,
    cache: true,
    dev: true,
  });
  const parsed = parseNetlifyToml(raw);
  assert.equal(parsed.build.publish.value, "dist");
  assert.equal(parsed.functions.node_bundler.value, "esbuild");
  assert.equal(parsed.redirects.length, 2);
  assert.equal(parsed.headers.length, 2);

  const report = lintNetlifyToml(raw);
  assert.equal(report.ok, true);
  assert.equal(report.score, 100);
  assert.equal(report.grade, "A+");
  assert.equal(report.issues.length, 0);
});

test("tools-engine: lintNetlifyToml detects shadowed redirects, loops, EOL node, invalid bundler, immutable HTML cache, and hardcoded secrets", () => {
  const syntheticSecret = ["sk", "proj", "0".repeat(28)].join("-");
  const bad = `
[build]
  command = "npm run build"

[build.environment]
  NODE_VERSION = "14"
  OPENAI_API_KEY = "${syntheticSecret}"

[functions]
  node_bundler = "webpack"

[[headers]]
  for = "/*"
  [headers.values]
    Cache-Control = "public, max-age=31536000, immutable"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200

[[redirects]]
  from = "/api/*"
  to = "/.netlify/functions/:splat"
  status = 200

[[redirects]]
  from = "/loop"
  to = "/loop"
  status = 301
`;
  const report = lintNetlifyToml(bad);
  const codes = new Set(report.issues.map((i) => i.code));
  assert.equal(report.ok, false);
  assert.ok(codes.has("MISSING_PUBLISH"));
  assert.ok(codes.has("EOL_NODE_VERSION"));
  assert.ok(codes.has("HARDCODED_SECRET"));
  assert.ok(codes.has("INVALID_BUNDLER"));
  assert.ok(codes.has("IMMUTABLE_HTML_CACHE"));
  assert.ok(codes.has("SHADOWED_REDIRECT"));
  assert.ok(codes.has("REDIRECT_LOOP"));
  assert.ok(report.score < 40);
});

test("tools-engine: autoFixNetlifyToml adds publish, adds security headers, and moves catch-all redirect last", () => {
  const broken = `
[build]
  command = "npm run build"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200

[[redirects]]
  from = "/api/*"
  to = "/.netlify/functions/:splat"
  status = 200
`;
  const { fixed, changes, lint } = autoFixNetlifyToml(broken);
  assert.ok(changes.length >= 3);
  assert.equal(lint.ok, true);
  assert.ok(lint.score >= 95);
  assert.ok(fixed.indexOf('from = "/api/*"') < fixed.indexOf('from = "/*"'));
  assert.match(fixed, /X-Frame-Options/);
});

test("tools-engine: simulateRedirects handles splats, placeholders, query params, conditions, static file shadowing, and TOML conversion", () => {
  const rules = `
/api/*  /.netlify/functions/:splat  200
/shop  id=:id  /products/:id  301!
/promo  /us-promo  302  Country=us
/about  /company  301
/*  /index.html  200
/never-runs  /nope  301
`;

  // Query param + forced redirect even when static file exists
  const qRes = simulateRedirects(rules, "/shop?id=42", { staticFileExists: true });
  assert.equal(qRes.matched, true);
  assert.equal(qRes.winner.target, "/products/42");
  assert.equal(qRes.winner.rule.force, true);

  // Condition match vs miss
  const usRes = simulateRedirects(rules, "/promo", { country: "us" });
  assert.equal(usRes.winner.target, "/us-promo");
  const deRes = simulateRedirects(rules, "/promo", { country: "de" });
  assert.equal(deRes.winner.target, "/index.html");

  // Non-forced rule shadowed when static file exists
  const shadowRes = simulateRedirects(rules, "/about", { staticFileExists: true });
  assert.equal(shadowRes.staticShadowed, true);
  assert.ok(shadowRes.trace.some((t) => t.outcome === "SHADOWED_BY_FILE"));

  // Shadowed rule after /* catch-all produces warning
  const apiRes = simulateRedirects(rules, "/api/users/99");
  assert.equal(apiRes.winner.target, "/.netlify/functions/users/99");
  assert.ok(apiRes.warnings.some((w) => /shadowed/i.test(w)));

  // Round-trip _redirects -> netlify.toml -> simulation
  const asToml = convertRedirectsToToml(rules);
  assert.match(asToml, /\[\[redirects\]\]/);
  assert.match(asToml, /force = true/);
  const fromTomlSim = simulateRedirects(asToml, "/api/users/99");
  assert.equal(fromTomlSim.winner.target, "/.netlify/functions/users/99");

  const backToFile = convertTomlRedirectsToFile(asToml);
  assert.match(backToFile, /\/shop\s+id=:id\s+\/products\/:id\s+301!/);
});

test("tools-engine: inspectHeaders merges matching blocks and grades security & caching", () => {
  const headersToml = `
[[headers]]
  for = "/*"
  [headers.values]
    X-Frame-Options = "SAMEORIGIN"
    X-Content-Type-Options = "nosniff"
    Referrer-Policy = "strict-origin-when-cross-origin"
    Permissions-Policy = "camera=()"
    Content-Security-Policy = "default-src 'self'"

[[headers]]
  for = "/assets/*"
  [headers.values]
    Cache-Control = "public, max-age=31536000, immutable"
`;
  const assetCheck = inspectHeaders(headersToml, "/assets/main.js");
  assert.equal(assetCheck.matchedCount, 2);
  assert.equal(assetCheck.grade, "A+");
  assert.equal(assetCheck.effectiveHeaders["Cache-Control"], "public, max-age=31536000, immutable");
  assert.equal(assetCheck.warnings.length, 0);

  const rawHeaders = `
/*
  Cache-Control: public, max-age=31536000, immutable
`;
  const htmlBad = inspectHeaders(rawHeaders, "/index.html");
  assert.ok(htmlBad.warnings.some((w) => /immutable/i.test(w)));
  assert.ok(htmlBad.score < 50);
});

test("knowledge: query-aware buildPromptKnowledge ranks relevant official docs first & searchKnowledge returns claims", async () => {
  const ranked = await buildPromptKnowledge({ query: "How do redirects splat rules and 301 work?" });
  assert.ok(Array.isArray(ranked.rankedSources));
  assert.equal(ranked.rankedSources[0], "netlify-ai");
  assert.equal(ranked.rankedSources[1], "redirects");

  const search = await searchKnowledge({ query: "blobs" });
  assert.ok(search.totalClaims > 0);
  assert.ok(search.matches.some((m) => m.id === "blobs-help" || m.id === "blobs"));
});

test("HTTP tooling & knowledge APIs work without local agent opt-in", async () => {
  const kRes = await handleRequest(new Request("http://127.0.0.1:8971/api/knowledge?q=redirects&limit=5"));
  assert.equal(kRes.status, 200);
  const kData = await kRes.json();
  assert.equal(kData.ok, true);
  assert.ok(kData.matches.length >= 1);

  const lintRes = await handleRequest(new Request("http://127.0.0.1:8971/api/tools/lint-toml", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ toml: '[build]\n  command = "npm run build"\n', fix: true }),
  }));
  assert.equal(lintRes.status, 200);
  const lintData = await lintRes.json();
  assert.equal(lintData.ok, true);
  assert.ok(lintData.autoFix.changes.length >= 1);

  const redirRes = await handleRequest(new Request("http://127.0.0.1:8971/api/tools/simulate-redirects", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ rules: "/api/* /.netlify/functions/:splat 200\n/* /index.html 200", path: "/api/ping", convertTo: "toml" }),
  }));
  assert.equal(redirRes.status, 200);
  const redirData = await redirRes.json();
  assert.equal(redirData.winner.target, "/.netlify/functions/ping");
  assert.match(redirData.converted, /\[\[redirects\]\]/);

  const hdrRes = await handleRequest(new Request("http://127.0.0.1:8971/api/tools/inspect-headers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ headers: '/*\n  X-Frame-Options: DENY\n  X-Content-Type-Options: nosniff\n', path: "/" }),
  }));
  assert.equal(hdrRes.status, 200);
  const hdrData = await hdrRes.json();
  assert.equal(hdrData.effectiveHeaders["X-Frame-Options"], "DENY");
});

test("CLI auditor: scripts/cove-audit.mjs --json audits this repository cleanly", () => {
  const script = resolve(process.cwd(), "scripts/cove-audit.mjs");
  const out = execFileSync(process.execPath, [script, ".", "--json"], { encoding: "utf8" });
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.errorCount, 0);
  assert.ok(parsed.toml.score >= 90);
});

test("Image CDN builder generates valid /.netlify/images URLs", () => {
  const url = buildImageCdnUrl({ url: "/assets/hero.png", w: "800", fit: "cover", fm: "avif", q: "85" });
  assert.match(url, /^\/\.netlify\/images\?/);
  assert.match(url, /url=%2Fassets%2Fhero\.png/);
  assert.match(url, /w=800/);
  assert.match(url, /fm=avif/);
  assert.match(url, /q=85/);
});

test("Netlify AI Gateway provider is fail-closed by default and activates only when COVE_ENABLE_AI_GATEWAY=1", async () => {
  const prevEnable = process.env.COVE_ENABLE_AI_GATEWAY;
  const prevKey = process.env.OPENAI_API_KEY;
  const prevBase = process.env.OPENAI_BASE_URL;
  delete process.env.COVE_ENABLE_AI_GATEWAY;
  process.env.OPENAI_API_KEY = "nf_gw_test_placeholder";
  process.env.OPENAI_BASE_URL = "https://ai-gateway.netlify.test/v1";
  try {
    const provider = new NetlifyAiGatewayProvider();
    const offStatus = await provider.available();
    assert.equal(offStatus.ok, false);
    assert.equal(detectNetlifyRuntime().aiGatewayDetected, true);
    assert.equal(detectNetlifyRuntime().aiGatewayEnabled, false);

    process.env.COVE_ENABLE_AI_GATEWAY = "1";
    const onStatus = await provider.available();
    assert.equal(onStatus.ok, true);
    assert.equal(onStatus.backend, "openai");
    assert.equal(detectNetlifyRuntime().aiGatewayEnabled, true);
  } finally {
    if (prevEnable == null) delete process.env.COVE_ENABLE_AI_GATEWAY;
    else process.env.COVE_ENABLE_AI_GATEWAY = prevEnable;
    if (prevKey == null) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevKey;
    if (prevBase == null) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = prevBase;
  }
});

test("SSRF url-probe blocks private IPs, localhost, HTTP, and metadata endpoints, and grades mocked Netlify Edge headers", async () => {
  assert.equal(isPrivateIp("127.0.0.1"), true);
  assert.equal(isPrivateIp("169.254.169.254"), true);
  assert.equal(isPrivateIp("10.0.0.5"), true);
  assert.equal(isPrivateIp("192.168.1.1"), true);
  assert.equal(isPrivateIp("100.64.0.1"), true);
  assert.equal(isPrivateIp("::1"), true);
  assert.equal(isPrivateIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateIp("93.184.216.34"), false);

  for (const blocked of [
    "http://example.com/",
    "https://localhost/",
    "https://127.0.0.1/",
    "https://169.254.169.254/latest/meta-data/",
    "https://internal.local/",
    "https://example.com:8443/",
  ]) {
    await assert.rejects(() => validatePublicHttpsUrl(blocked), /blocked|only/i, `should reject ${blocked}`);
  }

  // DNS rebinding to loopback must be blocked
  await assert.rejects(
    () => validatePublicHttpsUrl("https://evil.example.com/", { lookupImpl: async () => [{ address: "127.0.0.1", family: 4 }] }),
    /non-public|blocked/i,
  );

  // Mocked live Netlify Edge probe
  const report = await probeLiveUrl("https://cove-netlify-bot.netlify.app/", {
    lookupImpl: async () => [{ address: "75.2.60.5", family: 4 }],
    fetchImpl: async () =>
      new Response(null, {
        status: 200,
        headers: {
          server: "Netlify",
          "x-nf-request-id": "01TESTREQ",
          "cache-status": '"Netlify Edge"; hit',
          "x-frame-options": "SAMEORIGIN",
          "x-content-type-options": "nosniff",
          "referrer-policy": "strict-origin-when-cross-origin",
          "permissions-policy": "camera=()",
        },
      }),
  });
  assert.equal(report.ok, true);
  assert.equal(report.isNetlify, true);
  assert.equal(report.netlifyEdge.requestId, "01TESTREQ");
  assert.equal(report.grade, "A");
});

test("Cove MCP server dispatches initialize, tools/list, and tools/call cleanly", async () => {
  const init = await dispatchMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } });
  assert.equal(init.result.serverInfo.name, "cove-netlify-tools");

  const list = await dispatchMcpRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes("cove_lint_toml"));
  assert.ok(names.includes("cove_simulate_redirects"));
  assert.ok(names.includes("cove_inspect_headers"));
  assert.ok(names.includes("cove_search_knowledge"));
  assert.ok(names.includes("cove_audit_repo"));

  const call = await dispatchMcpRequest({
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name: "cove_lint_toml", arguments: { toml: '[build]\n  publish = "dist"\n', fix: true } },
  });
  const payload = JSON.parse(call.result.content[0].text);
  assert.equal(payload.ok, true);
  assert.ok(payload.autoFix.changes.some((c) => /headers/i.test(c)));
});

