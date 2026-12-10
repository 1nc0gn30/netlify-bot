#!/usr/bin/env node
/**
 * Cove CLI Auditor — deterministic local auditor for any Netlify repository.
 *
 * Usage:
 *   node scripts/cove-audit.mjs [targetDir] [--json] [--test-path /api/health] [--headers-path /] [--fix]
 *
 * Checks:
 *   - netlify.toml syntax, security headers, Node runtime, bundler, redirect ordering, secret leaks
 *   - _redirects or [[redirects]] trace for --test-path
 *   - _headers or [[headers]] security & caching grade for --headers-path
 *   - Publish directory hygiene: robots.txt, sitemap.xml, index.html viewport/JSON-LD/OpenGraph/alt tags
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  autoFixNetlifyToml,
  inspectHeaders,
  lintNetlifyToml,
  simulateRedirects,
} from "../public/tools-engine.js";

function parseArgs(argv) {
  const opts = {
    targetDir: ".",
    json: false,
    fix: false,
    testPath: "/api/health",
    headersPath: "/",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--json") opts.json = true;
    else if (arg === "--fix") opts.fix = true;
    else if (arg === "--test-path" && argv[i + 1]) opts.testPath = argv[++i];
    else if (arg === "--headers-path" && argv[i + 1]) opts.headersPath = argv[++i];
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

  const publishRel = tomlReport.summary?.publish || "public";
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
  --json                Output machine-readable JSON report
  --test-path <path>    Path to trace against redirects (default: /api/health)
  --headers-path <path> Path to evaluate effective headers (default: /)
  --fix                 Apply safe deterministic fixes to netlify.toml
  -h, --help            Show this help
`);
    process.exit(0);
  }
  const report = auditRepo(opts.targetDir, opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHuman(report);
  }
  process.exit(report.ok ? 0 : 1);
}
