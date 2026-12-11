#!/usr/bin/env node
/**
 * Cove CLI Auditor — deterministic local & CI auditor for any Netlify repository.
 *
 * Usage:
 *   node scripts/cove-audit.mjs [targetDir] [options]
 *
 * Options:
 *   --json                   Output machine-readable JSON
 *   --format <human|json|markdown> Output format (markdown is ideal for PR comments)
 *   --test-path <path>       Path to trace against redirects (default: /api/health)
 *   --headers-path <path>    Path to evaluate effective headers (default: /)
 *   --fix                    Apply safe deterministic fixes to netlify.toml
 *   --context <name>         Resolve netlify.toml deploy context inheritance (production, deploy-preview, etc.)
 *   --env <file>             Audit a local .env file safely (never prints raw secret values)
 *   --cron "<expr>"          Validate & explain a Netlify Scheduled Function UTC cron expression
 *   --check-dns <domain>     Run read-only live DNS & Let's Encrypt CAA audit for a custom domain
 *   --diagnose <file|text>   Diagnose a Netlify build/deploy/function error log
 *   --check-url <https://..> SSRF-hardened live HTTPS header, Edge CDN & discovery probe
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  auditEnvFile,
  autoFixNetlifyToml,
  detectFrameworkFromPackageJson,
  diagnoseNetlifyError,
  explainCronSchedule,
  formatAuditMarkdown,
  inspectHeaders,
  lintNetlifyToml,
  resolveContextConfig,
  simulateRedirects,
} from "../public/tools-engine.js";
import { probeLiveUrl } from "../netlify/server/lib/url-probe.js";
import { inspectNetlifyDns } from "../netlify/server/lib/dns-probe.js";

function parseArgs(argv) {
  const opts = {
    targetDir: ".",
    format: "human",
    fix: false,
    testPath: "/api/health",
    headersPath: "/",
    context: null,
    envFile: null,
    cron: null,
    checkDns: null,
    diagnose: null,
    checkUrl: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--json") opts.format = "json";
    else if (arg === "--format" && argv[i + 1]) opts.format = argv[++i].toLowerCase();
    else if (arg === "--fix") opts.fix = true;
    else if (arg === "--test-path" && argv[i + 1]) opts.testPath = argv[++i];
    else if (arg === "--headers-path" && argv[i + 1]) opts.headersPath = argv[++i];
    else if (arg === "--context" && argv[i + 1]) opts.context = argv[++i];
    else if (arg === "--env" && argv[i + 1]) opts.envFile = argv[++i];
    else if (arg === "--cron" && argv[i + 1]) opts.cron = argv[++i];
    else if (arg === "--check-dns" && argv[i + 1]) opts.checkDns = argv[++i];
    else if (arg === "--diagnose" && argv[i + 1]) opts.diagnose = argv[++i];
    else if (arg === "--check-url" && argv[i + 1]) opts.checkUrl = argv[++i];
    else if (!arg.startsWith("-")) opts.targetDir = arg;
  }
  return opts;
}

function auditPublishDir(root, publishRel) {
  const pubDir = resolve(root, publishRel || "public");
  const checks = [];
  const add = (id, ok, msg, level = "warn") => checks.push({ id, ok, level: ok ? "pass" : level, msg });

  if (!existsSync(pubDir)) {
    add("publish-dir", false, `Publish directory "${publishRel || "public"}" does not exist yet.`, "warn");
    return { publishDir: pubDir, checks };
  }
  add("publish-dir", true, `Publish directory exists (${publishRel || "public"}).`);

  const robotsPath = join(pubDir, "robots.txt");
  if (existsSync(robotsPath)) {
    const robots = readFileSync(robotsPath, "utf8");
    const hasSitemap = /Sitemap:\s*https?:\/\//i.test(robots);
    add("robots-txt", hasSitemap, hasSitemap ? "robots.txt present with Sitemap directive." : "robots.txt present but missing Sitemap directive.");
  } else {
    add("robots-txt", false, "Missing robots.txt in publish directory.");
  }

  const sitemapPath = join(pubDir, "sitemap.xml");
  add("sitemap-xml", existsSync(sitemapPath), existsSync(sitemapPath) ? "sitemap.xml present." : "Missing sitemap.xml in publish directory.");

  const llmsPath = join(pubDir, "llms.txt");
  add("llms-txt", existsSync(llmsPath), existsSync(llmsPath) ? "llms.txt present for AI agent discovery." : "Optional: add llms.txt for AI agent discovery.", "info");

  const indexPath = join(pubDir, "index.html");
  if (existsSync(indexPath)) {
    const html = readFileSync(indexPath, "utf8");
    const hasViewport = /<meta\s+[^>]*name=["']viewport["']/i.test(html);
    const hasJsonLd = /<script\s+type=["']application\/ld\+json["']>/i.test(html);
    const hasOg = /<meta\s+property=["']og:title["']/i.test(html);
    const imgs = [...html.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
    const missingAlt = imgs.filter((tag) => !/\balt=["'][^"']+["']/i.test(tag));

    add("html-viewport", hasViewport, hasViewport ? "index.html has responsive viewport meta tag." : "index.html missing viewport meta tag.", "error");
    add("html-jsonld", hasJsonLd, hasJsonLd ? "index.html includes Schema.org JSON-LD graph." : "index.html missing JSON-LD structured data.");
    add("html-og", hasOg, hasOg ? "index.html includes OpenGraph metadata." : "index.html missing og:title metadata.");
    add(
      "html-img-alt",
      missingAlt.length === 0,
      missingAlt.length === 0 ? `All ${imgs.length} <img> tag(s) have non-empty alt text.` : `${missingAlt.length} <img> tag(s) missing alt text.`,
      "error",
    );
  } else {
    add("index-html", false, "No index.html found in publish directory.", "info");
  }

  return { publishDir: pubDir, checks };
}

export function auditRepo(targetDir, opts = {}) {
  const root = resolve(targetDir || ".");
  const pkgPath = join(root, "package.json");
  let pkg = null;
  if (existsSync(pkgPath)) {
    try {
      pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    } catch {
      pkg = null;
    }
  }
  const framework = detectFrameworkFromPackageJson(pkg);

  const tomlPath = join(root, "netlify.toml");
  const hasToml = existsSync(tomlPath);
  let tomlRaw = hasToml ? readFileSync(tomlPath, "utf8") : "";
  let tomlFixes = [];

  if (hasToml && opts.fix) {
    const fixed = autoFixNetlifyToml(tomlRaw);
    if (fixed.changes.length) {
      writeFileSync(tomlPath, fixed.fixed, "utf8");
      tomlRaw = fixed.fixed;
      tomlFixes = fixed.changes;
    }
  }

  const tomlReport = hasToml
    ? lintNetlifyToml(tomlRaw)
    : {
        ok: false,
        score: 0,
        grade: "F",
        issues: [{ level: "error", code: "NO_TOML", line: null, msg: "No netlify.toml found in target directory." }],
        summary: {},
      };

  // Framework-aware advisory: warn if Next.js/Nuxt/Remix SSR has a manual SPA catch-all
  const frameworkWarnings = [];
  if (
    framework.isSsr &&
    ["nextjs", "nuxt", "remix"].includes(framework.id) &&
    /from\s*=\s*"\/\*"[\s\S]{0,80}to\s*=\s*"\/index\.html"/.test(tomlRaw)
  ) {
    frameworkWarnings.push(`${framework.label} handles SSR routing natively — a manual \`/* -> /index.html 200\` SPA rewrite can intercept SSR routes.`);
  }

  const publishRel = tomlReport.summary?.publish || framework.defaultPublish || "public";
  const pubDir = resolve(root, publishRel);

  const redirectsFile = existsSync(join(pubDir, "_redirects"))
    ? join(pubDir, "_redirects")
    : existsSync(join(root, "_redirects"))
      ? join(root, "_redirects")
      : null;
  const redirectSource = redirectsFile ? readFileSync(redirectsFile, "utf8") : tomlRaw;
  const redirectReport = simulateRedirects(redirectSource, opts.testPath || "/api/health");

  const headersFile = existsSync(join(pubDir, "_headers"))
    ? join(pubDir, "_headers")
    : existsSync(join(root, "_headers"))
      ? join(root, "_headers")
      : null;
  const headersSource = headersFile ? readFileSync(headersFile, "utf8") : tomlRaw;
  const headersReport = inspectHeaders(headersSource, opts.headersPath || "/");

  const publishReport = auditPublishDir(root, publishRel);

  const hardErrors = [
    ...tomlReport.issues.filter((i) => i.level === "error"),
    ...publishReport.checks.filter((c) => !c.ok && c.level === "error"),
  ];

  return {
    ok: hardErrors.length === 0,
    targetDir: root,
    framework,
    frameworkWarnings,
    tomlPath: hasToml ? tomlPath : null,
    fixesApplied: tomlFixes,
    toml: tomlReport,
    redirects: {
      source: redirectsFile || (hasToml ? tomlPath : null),
      ...redirectReport,
    },
    headers: {
      source: headersFile || (hasToml ? tomlPath : null),
      ...headersReport,
    },
    publish: publishReport,
    errorCount: hardErrors.length,
  };
}

function printHuman(report) {
  console.log(`\nCove Netlify Repo Audit — ${report.targetDir}`);
  console.log("=".repeat(64));
  console.log(`Framework    : ${report.framework.label} (${report.framework.isSsr ? "SSR / Server" : "Static / SPA"})`);
  for (const note of report.framework.notes || []) console.log(`  [INFO] ${note}`);
  for (const fw of report.frameworkWarnings || []) console.log(`  [WARN] ${fw}`);
  console.log(`netlify.toml : Grade ${report.toml.grade} (${report.toml.score}/100) · publish=${report.toml.summary?.publish || "(none)"} · redirects=${report.toml.summary?.redirectCount ?? 0} · headers=${report.toml.summary?.headerCount ?? 0}`);
  if (report.fixesApplied.length) {
    console.log("Auto-fixes applied:");
    for (const c of report.fixesApplied) console.log(`  + ${c}`);
  }
  if (report.toml.issues.length) {
    for (const issue of report.toml.issues) {
      console.log(`  [${issue.level.toUpperCase()}] ${issue.code}: ${issue.msg}`);
    }
  } else {
    console.log("  [PASS] Zero netlify.toml lint issues.");
  }

  console.log(`\nHeaders (${report.headers.requestPath}): Grade ${report.headers.grade} (${report.headers.score}/100) · ${Object.keys(report.headers.effectiveHeaders).length} effective header(s)`);
  for (const w of report.headers.warnings) console.log(`  [WARN] ${w}`);

  console.log(`\nRedirect trace (${report.redirects.requestPath}): ${report.redirects.matched ? `MATCH line ${report.redirects.winner.rule.lineNo} -> ${report.redirects.winner.target} (${report.redirects.winner.rule.status})` : "No rule matched (static lookup)"}`);
  for (const w of report.redirects.warnings) console.log(`  [WARN] ${w}`);

  console.log(`\nPublish hygiene (${report.publish.publishDir}):`);
  for (const c of report.publish.checks) {
    console.log(`  [${c.ok ? "PASS" : c.level.toUpperCase()}] ${c.id}: ${c.msg}`);
  }

  console.log(`\nOverall: ${report.ok ? "PASS (0 blocking errors)" : `FAIL (${report.errorCount} blocking error(s))`}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(`Usage: node scripts/cove-audit.mjs [targetDir] [options]

Options:
  --json                         Output machine-readable JSON report
  --format <human|json|markdown> Output format (default: human)
  --test-path <path>             Path to trace against redirects (default: /api/health)
  --headers-path <path>          Path to evaluate effective headers (default: /)
  --fix                          Apply safe deterministic fixes to netlify.toml
  --context <name>               Resolve netlify.toml deploy context cascade (production, deploy-preview, etc.)
  --env <file>                   Audit a local .env file safely without printing secret values
  --cron "<expr>"                Validate & explain a Netlify Scheduled Function UTC cron schedule
  --check-dns <domain>           Run live read-only Netlify DNS & Let's Encrypt CAA check
  --diagnose <file|text>         Diagnose a Netlify build/deploy/function error
  --check-url <https://...>      SSRF-hardened live HTTPS header & Netlify Edge probe
  -h, --help                     Show this help
`);
    process.exit(0);
  }

  if (opts.cron) {
    const cronRes = explainCronSchedule(opts.cron);
    if (opts.format === "json") {
      console.log(JSON.stringify(cronRes, null, 2));
    } else if (!cronRes.ok) {
      console.error(`Invalid cron: ${cronRes.error}`);
    } else {
      console.log(`\nCove Scheduled Function Cron — ${cronRes.expression} (${cronRes.timezone})`);
      console.log(`Schedule : ${cronRes.description}`);
      console.log("Next 5 UTC runs:");
      for (const ts of cronRes.nextRuns) console.log(`  - ${ts}`);
      for (const w of cronRes.warnings) console.log(`  [WARN] ${w}`);
      console.log();
    }
    process.exit(cronRes.ok ? 0 : 1);
  }

  if (opts.checkDns) {
    const dnsRes = await inspectNetlifyDns(opts.checkDns);
    if (opts.format === "json") {
      console.log(JSON.stringify(dnsRes, null, 2));
    } else {
      console.log(`\nCove Netlify DNS & SSL/CAA Check — ${dnsRes.domain}`);
      console.log(`Netlify routed: ${dnsRes.isNetlifyDomain ? "YES" : "NO"} · Netlify DNS (NS1): ${dnsRes.usesNetlifyDns ? "YES" : "NO"} · Let's Encrypt CAA: ${dnsRes.allowsLetsEncrypt ? "OK" : "BLOCKED"}`);
      for (const c of dnsRes.checks) console.log(`  [${c.ok ? "PASS" : c.level.toUpperCase()}] ${c.id}: ${c.msg}`);
      console.log();
    }
    process.exit(dnsRes.ok ? 0 : 1);
  }

  if (opts.envFile) {
    const envPath = resolve(opts.envFile);
    if (!existsSync(envPath)) {
      console.error(`File not found: ${envPath}`);
      process.exit(1);
    }
    const envReport = auditEnvFile(readFileSync(envPath, "utf8"), { context: opts.context || "production" });
    if (opts.format === "json") {
      console.log(JSON.stringify(envReport, null, 2));
    } else {
      console.log(`\nCove .env Security Audit — ${envPath}`);
      console.log(`Grade ${envReport.grade} (${envReport.score}/100) · ${envReport.totalVars} vars (${envReport.secretVarsCount} secret-like, ${envReport.clientVarsCount} client-prefixed)`);
      if (!envReport.issues.length) console.log("  [PASS] Zero .env security or syntax issues.");
      for (const issue of envReport.issues) console.log(`  [${issue.level.toUpperCase()}] ${issue.code}: ${issue.msg}`);
      if (envReport.omitKeysHint) console.log(`\nSuggested public omit list:\n  ${envReport.omitKeysHint}`);
      if (envReport.cliCommands.length) {
        console.log(`\nMasked Netlify CLI import commands (${envReport.context}):`);
        for (const cmd of envReport.cliCommands) console.log(`  ${cmd}`);
      }
      console.log();
    }
    process.exit(envReport.ok ? 0 : 1);
  }

  if (opts.context) {
    const tomlPath = join(resolve(opts.targetDir), "netlify.toml");
    if (!existsSync(tomlPath)) {
      console.error(`No netlify.toml found at ${tomlPath}`);
      process.exit(1);
    }
    const resolved = resolveContextConfig(readFileSync(tomlPath, "utf8"), opts.context);
    if (opts.format === "json") {
      console.log(JSON.stringify(resolved, null, 2));
    } else {
      console.log(`\nCove Deploy Context Cascade — [${resolved.context}] (${tomlPath})`);
      console.log(`Explicit block: ${resolved.hasExplicitContext ? "yes" : "no (inherits [build])"} · Known contexts: ${resolved.availableContexts.join(", ")}`);
      console.log("Build:");
      for (const [k, v] of Object.entries(resolved.build)) {
        console.log(`  ${k} = ${JSON.stringify(v)}  (from ${resolved.buildSources[k]})`);
      }
      const envEntries = Object.entries(resolved.environment);
      if (envEntries.length) {
        console.log("Environment:");
        for (const [k, v] of envEntries) {
          console.log(`  ${k} = ${JSON.stringify(v)}  (from ${resolved.envSources[k]})`);
        }
      }
      for (const w of resolved.warnings) console.log(`  [WARN] ${w}`);
      console.log();
    }
    process.exit(0);
  }

  if (opts.diagnose) {
    const raw = existsSync(opts.diagnose) ? readFileSync(opts.diagnose, "utf8") : opts.diagnose;
    const diag = diagnoseNetlifyError(raw);
    if (opts.format === "json") {
      console.log(JSON.stringify(diag, null, 2));
    } else {
      console.log(`\nCove Netlify Error Doctor — ${diag.summary}`);
      for (const m of diag.matches) {
        console.log(`\n[${m.category} · ${m.confidence.toUpperCase()}] ${m.title}`);
        console.log(`Cause: ${m.cause}`);
        console.log(`Fix  : ${m.fixSummary}`);
        console.log(`Docs : ${m.docsUrl}`);
        console.log(`---\n${m.snippet}\n---`);
      }
    }
    process.exit(0);
  }

  if (opts.checkUrl) {
    const live = await probeLiveUrl(opts.checkUrl, { checkDiscovery: true });
    if (opts.format === "json") {
      console.log(JSON.stringify(live, null, 2));
    } else {
      console.log(`\nCove Live Probe — ${live.url}`);
      console.log(`HTTP ${live.status} · ${live.latencyMs}ms · ${live.isNetlify ? "Netlify Edge CDN" : live.netlifyEdge?.server || "HTTPS"} · Grade ${live.grade} (${live.score}/100)`);
      if (live.discovery) {
        console.log(`Discovery: robots.txt=${live.discovery.robotsTxt.status} · sitemap.xml=${live.discovery.sitemapXml.status} · llms.txt=${live.discovery.llmsTxt.status}`);
      }
      for (const c of live.checks) console.log(`  [${c.ok ? "PASS" : c.level.toUpperCase()}] ${c.header}: ${c.msg}`);
    }
    process.exit(live.ok ? 0 : 1);
  }

  const report = auditRepo(opts.targetDir, opts);
  if (opts.format === "json") {
    console.log(JSON.stringify(report, null, 2));
  } else if (opts.format === "markdown" || opts.format === "md") {
    console.log(formatAuditMarkdown(report));
  } else {
    printHuman(report);
  }
  process.exit(report.ok ? 0 : 1);
}
