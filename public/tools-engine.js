/**
 * Cove Deterministic Netlify Tools Engine
 *
 * Shared pure-JS engine powering:
 *   1. netlify.toml parser, semantic linter, security auditor & auto-fixer
 *   2. _redirects / [[redirects]] simulator with query/condition/shadowing trace & converter
 *   3. _headers / [[headers]] route inspector & security grader
 *   4. netlify.toml config generator (SPA, Functions, Edge, Netlify Server, Monorepo)
 *
 * Runs identically in the browser (100% offline/client-side), in Netlify Functions /
 * Netlify Server API routes, and in scripts/cove-audit.mjs.
 */

import {
  DIAGNOSTIC_CATALOG,
  detectFrameworkFromPackageJson,
  diagnoseNetlifyError,
  formatAuditMarkdown,
} from "./netlify-diagnostics.js";
import { SCAFFOLD_TEMPLATES, generateScaffold } from "./netlify-scaffolder.js";
import { CACHE_PRESETS, auditEnvFile, buildNetlifyCacheHeaders, explainCronSchedule, generateDnsBlueprint } from "./netlify-platform-tools.js";

const VALID_REDIRECT_STATUSES = new Set([200, 301, 302, 303, 307, 308, 404, 410, 451]);
const VALID_BUNDLERS = new Set(["esbuild", "zisi", "nft"]);
const SECRET_PATTERNS = [
  { name: "Anthropic API key", re: /sk-ant-api03-[A-Za-z0-9_-]{16,}/ },
  { name: "OpenAI API key", re: /sk-(?:proj-)?[A-Za-z0-9_-]{24,}/ },
  { name: "OpenRouter key", re: /sk-or-v1-[a-f0-9]{24,}/i },
  { name: "Netlify personal token", re: /\bnfp_[A-Za-z0-9]{20,}\b/ },
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
  { name: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
];

function stripInlineComment(line) {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      continue;
    }
    if (ch === "#" && !inDouble && !inSingle) {
      return line.slice(0, i);
    }
  }
  return line;
}

function hasUnbalancedQuotes(line) {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inDouble) {
      escaped = true;
      continue;
    }
    if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === "'" && !inDouble) inSingle = !inSingle;
  }
  return inDouble || inSingle;
}

function parseTomlValue(raw) {
  const v = String(raw || "").trim();
  if (!v) return "";
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    return v.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
  if (v === "true") return true;
  if (v === "false") return false;
  if (/^-?\d+$/.test(v)) return Number.parseInt(v, 10);
  if (v.startsWith("[") && v.endsWith("]")) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    const items = [];
    let cur = "";
    let inQ = false;
    let qChar = "";
    for (let i = 0; i < inner.length; i += 1) {
      const ch = inner[i];
      if (!inQ && (ch === '"' || ch === "'")) {
        inQ = true;
        qChar = ch;
        cur += ch;
      } else if (inQ && ch === qChar && inner[i - 1] !== "\\") {
        inQ = false;
        cur += ch;
      } else if (!inQ && ch === ",") {
        if (cur.trim()) items.push(parseTomlValue(cur.trim()));
        cur = "";
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) items.push(parseTomlValue(cur.trim()));
    return items;
  }
  if (v.startsWith("{") && v.endsWith("}")) {
    const obj = {};
    const inner = v.slice(1, -1).trim();
    if (!inner) return obj;
    for (const pair of inner.split(",")) {
      const eq = pair.indexOf("=");
      if (eq === -1) continue;
      const key = pair.slice(0, eq).trim().replace(/^["']|["']$/g, "");
      const val = parseTomlValue(pair.slice(eq + 1).trim());
      if (key) obj[key] = val;
    }
    return obj;
  }
  return v;
}

/**
 * Parse a netlify.toml string into structured blocks with line numbers and syntax errors.
 */
export function parseNetlifyToml(raw) {
  const lines = String(raw || "").split(/\r?\n/);
  const result = {
    build: {},
    buildEnv: {},
    functions: {},
    dev: {},
    contexts: {},
    redirects: [],
    headers: [],
    edgeFunctions: [],
    plugins: [],
    images: {},
    syntaxErrors: [],
  };

  let section = null;
  let currentRedirect = null;
  let currentHeader = null;
  let currentEdge = null;
  let currentPlugin = null;

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const stripped = stripInlineComment(lines[i]).trim();
    if (!stripped) continue;

    if (stripped.startsWith("[")) {
      if (!stripped.endsWith("]") || (stripped.startsWith("[[") && !stripped.endsWith("]]"))) {
        result.syntaxErrors.push({ line: lineNo, msg: `Unclosed section header: ${stripped}` });
        continue;
      }
      const isArray = stripped.startsWith("[[") && stripped.endsWith("]]");
      const name = (isArray ? stripped.slice(2, -2) : stripped.slice(1, -1)).trim();
      section = name;

      if (isArray && name === "redirects") {
        currentRedirect = { line: lineNo, from: "", to: "", status: 301, force: false, query: {}, conditions: {} };
        result.redirects.push(currentRedirect);
      } else if (isArray && name === "headers") {
        currentHeader = { line: lineNo, for: "", values: {} };
        result.headers.push(currentHeader);
      } else if (isArray && name === "edge_functions") {
        currentEdge = { line: lineNo, path: "", function: "" };
        result.edgeFunctions.push(currentEdge);
      } else if (isArray && name === "plugins") {
        currentPlugin = { line: lineNo, package: "" };
        result.plugins.push(currentPlugin);
      } else if (name.startsWith("context.")) {
        const ctxName = name.split(".")[1] || "default";
        if (!result.contexts[ctxName]) result.contexts[ctxName] = { env: {}, values: {} };
      }
      continue;
    }

    if (hasUnbalancedQuotes(stripped)) {
      result.syntaxErrors.push({ line: lineNo, msg: "Unbalanced quotes in assignment." });
      continue;
    }

    const eq = stripped.indexOf("=");
    if (eq === -1) {
      result.syntaxErrors.push({ line: lineNo, msg: `Expected key = value syntax, got: ${stripped.slice(0, 60)}` });
      continue;
    }

    const rawKey = stripped.slice(0, eq).trim().replace(/^["']|["']$/g, "");
    const rawVal = stripped.slice(eq + 1).trim();
    const val = parseTomlValue(rawVal);

    if (section === "build") {
      result.build[rawKey] = { value: val, line: lineNo };
    } else if (section === "build.environment") {
      result.buildEnv[rawKey] = { value: val, line: lineNo };
    } else if (section === "functions" || section?.startsWith("functions.")) {
      result.functions[rawKey] = { value: val, line: lineNo };
    } else if (section === "dev") {
      result.dev[rawKey] = { value: val, line: lineNo };
    } else if (section === "redirects" && currentRedirect) {
      currentRedirect[rawKey] = val;
    } else if (section === "redirects.query" && currentRedirect) {
      currentRedirect.query[rawKey] = String(val);
    } else if (section === "redirects.conditions" && currentRedirect) {
      currentRedirect.conditions[rawKey] = Array.isArray(val) ? val : [String(val)];
    } else if (section === "headers" && currentHeader) {
      if (rawKey === "for") currentHeader.for = String(val);
    } else if (section === "headers.values" && currentHeader) {
      currentHeader.values[rawKey] = { value: String(val), line: lineNo };
    } else if (section === "edge_functions" && currentEdge) {
      currentEdge[rawKey] = val;
    } else if (section === "plugins" && currentPlugin) {
      currentPlugin[rawKey] = val;
    } else if (section === "images") {
      result.images[rawKey] = { value: val, line: lineNo };
    } else if (section?.startsWith("context.")) {
      const parts = section.split(".");
      const ctxName = parts[1] || "default";
      if (!result.contexts[ctxName]) result.contexts[ctxName] = { env: {}, values: {} };
      if (parts[2] === "environment") {
        result.contexts[ctxName].env[rawKey] = { value: val, line: lineNo };
      } else {
        result.contexts[ctxName].values[rawKey] = { value: val, line: lineNo };
      }
    }
  }

  return result;
}

function scoreToGrade(score) {
  if (score >= 95) return "A+";
  if (score >= 88) return "A";
  if (score >= 76) return "B";
  if (score >= 62) return "C";
  if (score >= 45) return "D";
  return "F";
}

/**
 * Lint a netlify.toml string for syntax, security, caching, redirect ordering, and runtime pitfalls.
 */
export function lintNetlifyToml(raw) {
  const parsed = parseNetlifyToml(raw);
  const issues = [];
  let score = 100;

  const push = (level, code, msg, line = null, penalty = 0) => {
    issues.push({ level, code, msg, line });
    score = Math.max(0, score - penalty);
  };

  for (const err of parsed.syntaxErrors) {
    push("error", "TOML_SYNTAX", `Line ${err.line}: ${err.msg}`, err.line, 20);
  }

  const publish = parsed.build.publish?.value ? String(parsed.build.publish.value).trim() : "";
  if (!publish) {
    push("warn", "MISSING_PUBLISH", 'Missing publish = "..." inside [build]. Netlify requires a publish directory.', null, 12);
  } else if (publish === "." || publish === "/") {
    push("info", "ROOT_PUBLISH", `publish = "${publish}" publishes the repository root. Make sure secrets and config files are not exposed.`, parsed.build.publish.line, 3);
  }

  const nodeVerRaw = parsed.buildEnv.NODE_VERSION?.value;
  if (nodeVerRaw !== undefined && nodeVerRaw !== "") {
    const major = Number.parseInt(String(nodeVerRaw).replace(/^v/i, ""), 10);
    if (!Number.isNaN(major) && major < 18) {
      push("warn", "EOL_NODE_VERSION", `NODE_VERSION = "${nodeVerRaw}" is end-of-life. Use Node 20, 22, or 24+.`, parsed.buildEnv.NODE_VERSION.line, 8);
    }
  }

  const bundler = parsed.functions.node_bundler?.value;
  if (bundler && !VALID_BUNDLERS.has(String(bundler))) {
    push("error", "INVALID_BUNDLER", `Invalid node_bundler = "${bundler}". Expected "esbuild", "zisi", or "nft".`, parsed.functions.node_bundler.line, 15);
  }

  // Secret scanning in [build.environment] and [context.*.environment]
  const envEntries = [
    ...Object.entries(parsed.buildEnv).map(([k, v]) => ({ scope: "build.environment", key: k, ...v })),
    ...Object.entries(parsed.contexts).flatMap(([ctx, data]) =>
      Object.entries(data.env).map(([k, v]) => ({ scope: `context.${ctx}.environment`, key: k, ...v })),
    ),
  ];
  for (const entry of envEntries) {
    const strVal = String(entry.value ?? "");
    for (const pat of SECRET_PATTERNS) {
      if (pat.re.test(strVal)) {
        push(
          "error",
          "HARDCODED_SECRET",
          `Line ${entry.line}: Possible ${pat.name} hardcoded in [${entry.scope}] (${entry.key}). Move secrets to \`netlify env:set ${entry.key} --secret\`.`,
          entry.line,
          25,
        );
      }
    }
  }

  // Edge function checks
  for (const ef of parsed.edgeFunctions) {
    if (!ef.path || !ef.function) {
      push("error", "INCOMPLETE_EDGE_FN", `Line ${ef.line}: [[edge_functions]] requires both \`path\` and \`function\`.`, ef.line, 12);
    }
  }

  // Redirect checks
  let sawUnconditionalCatchAll = false;
  for (const r of parsed.redirects) {
    if (!r.from || !r.to) {
      push("error", "INCOMPLETE_REDIRECT", `Line ${r.line}: [[redirects]] must include both \`from\` and \`to\`.`, r.line, 15);
      continue;
    }
    const statusNum = Number(r.status || 301);
    if (!VALID_REDIRECT_STATUSES.has(statusNum)) {
      push("warn", "UNUSUAL_STATUS", `Line ${r.line}: Redirect status ${r.status} is non-standard for Netlify (use 200, 301, 302, 307, 308, 404, 410).`, r.line, 10);
    }
    if (String(r.from).trim() === String(r.to).trim() && !Object.keys(r.conditions || {}).length) {
      push("error", "REDIRECT_LOOP", `Line ${r.line}: Redirect loop detected (\`${r.from}\` → \`${r.to}\`).`, r.line, 20);
    }
    if (sawUnconditionalCatchAll) {
      push("warn", "SHADOWED_REDIRECT", `Line ${r.line}: Redirect \`${r.from}\` appears after \`from = "/*"\` and will be shadowed.`, r.line, 15);
    }
    const hasConditions = Object.keys(r.conditions || {}).length > 0 || Object.keys(r.query || {}).length > 0;
    if (r.from === "/*" && !hasConditions) {
      sawUnconditionalCatchAll = true;
    }
  }

  // Headers checks
  if (!parsed.headers.length) {
    push("warn", "NO_HEADERS", "No [[headers]] block detected. Add baseline security headers (X-Frame-Options, X-Content-Type-Options, Referrer-Policy).", null, 8);
  } else {
    const globalHeaders = {};
    for (const h of parsed.headers) {
      if (!h.for) {
        push("error", "HEADER_MISSING_FOR", `Line ${h.line}: [[headers]] block is missing \`for = "/..."\`.`, h.line, 12);
      }
      for (const [k, meta] of Object.entries(h.values)) {
        const lowerK = k.toLowerCase();
        if (h.for === "/*" || h.for === "/") {
          globalHeaders[lowerK] = meta.value;
          if (lowerK === "cache-control" && /immutable/i.test(meta.value)) {
            push("warn", "IMMUTABLE_HTML_CACHE", `Line ${meta.line}: Avoid \`immutable\` Cache-Control on \`${h.for}\` — it can pin stale HTML across atomic deploys. Scope immutable caching to hashed \`/assets/*\`.`, meta.line, 12);
          }
        }
      }
    }
    const missingSec = [];
    if (!globalHeaders["x-frame-options"] && !/frame-ancestors/i.test(globalHeaders["content-security-policy"] || "")) {
      missingSec.push("X-Frame-Options");
    }
    if (!globalHeaders["x-content-type-options"]) missingSec.push("X-Content-Type-Options");
    if (!globalHeaders["referrer-policy"]) missingSec.push("Referrer-Policy");
    if (missingSec.length) {
      push("info", "MISSING_SEC_HEADERS", `Recommended global security headers missing on /*: ${missingSec.join(", ")}.`, null, missingSec.length * 2);
    }
  }

  const hasError = issues.some((i) => i.level === "error");
  return {
    ok: !hasError,
    score,
    grade: scoreToGrade(score),
    issues,
    summary: {
      publish: publish || null,
      command: parsed.build.command?.value || null,
      nodeVersion: nodeVerRaw ? String(nodeVerRaw) : null,
      functionsDir: parsed.functions.directory?.value || null,
      nodeBundler: bundler ? String(bundler) : null,
      redirectCount: parsed.redirects.length,
      headerCount: parsed.headers.length,
      edgeFunctionCount: parsed.edgeFunctions.length,
      contexts: Object.keys(parsed.contexts),
    },
  };
}

/**
 * Deterministic auto-fix for common netlify.toml issues (missing publish, missing security headers, catch-all ordering).
 */
export function autoFixNetlifyToml(raw) {
  let text = String(raw || "").trimEnd();
  const changes = [];
  const lint = lintNetlifyToml(text);

  if (lint.issues.some((i) => i.code === "MISSING_PUBLISH")) {
    if (/^\[build\]/m.test(text)) {
      text = text.replace(/^\[build\]/m, '[build]\n  publish = "dist"');
    } else {
      text = `[build]\n  publish = "dist"\n\n${text}`.trim();
    }
    changes.push('Added publish = "dist" under [build].');
  }

  if (lint.issues.some((i) => i.code === "EOL_NODE_VERSION")) {
    text = text.replace(/^(\s*NODE_VERSION\s*=\s*)["']?[^"'\n]+["']?/m, '$1"22"');
    changes.push('Upgraded end-of-life NODE_VERSION to "22" LTS.');
  }

  if (lint.issues.some((i) => i.code === "INVALID_BUNDLER")) {
    text = text.replace(/^(\s*node_bundler\s*=\s*)["']?[^"'\n]+["']?/m, '$1"esbuild"');
    changes.push('Switched invalid [functions].node_bundler to "esbuild".');
  }

  if (lint.issues.some((i) => i.code === "SHADOWED_REDIRECT")) {
    // Move unconditional catch-all `from = "/*"` redirect block to the end of the file.
    const blockRe = /\n?\[\[redirects\]\][\s\S]*?(?=\n\[|$)/g;
    const catchAlls = [];
    const stripped = text.replace(blockRe, (block) => {
      if (/^\s*from\s*=\s*"\/\*"/m.test(block) && !/\[redirects\.(conditions|query)\]/m.test(block)) {
        catchAlls.push(block.trim());
        return "";
      }
      return block;
    });
    if (catchAlls.length) {
      text = `${stripped.trimEnd()}\n\n${catchAlls.join("\n\n")}`;
      changes.push('Moved catch-all [[redirects]] (from = "/*") to the end so specific rules execute first.');
    }
  }

  if (lint.issues.some((i) => i.code === "NO_HEADERS")) {
    text = `${text}\n\n[[headers]]\n  for = "/*"\n  [headers.values]\n    X-Frame-Options = "SAMEORIGIN"\n    X-Content-Type-Options = "nosniff"\n    Referrer-Policy = "strict-origin-when-cross-origin"`;
    changes.push("Added baseline security [[headers]] block for /*.");
  }

  return {
    fixed: `${text.trimEnd()}\n`,
    changes,
    lint: lintNetlifyToml(`${text.trimEnd()}\n`),
  };
}

/**
 * Generate a clean netlify.toml from structured configuration options.
 */
export function generateNetlifyToml(opts = {}) {
  const pub = String(opts.publish || "dist").trim() || "dist";
  const cmd = String(opts.command || "").trim();
  const nodeVer = String(opts.node || "").trim();
  const fnDir = String(opts.functions || "").trim();
  const edgePath = String(opts.edgePath || "").trim();
  const edgeFn = String(opts.edgeFunction || "").trim();
  const apiProxy = Boolean(opts.apiProxy);
  const spa = Boolean(opts.spa);
  const headers = Boolean(opts.headers);
  const cache = Boolean(opts.cache);
  const dev = Boolean(opts.dev);
  const previewContext = Boolean(opts.previewContext);
  const devPort = Number.parseInt(String(opts.devPort || 8888), 10) || 8888;

  const lines = ["[build]"];
  if (cmd) lines.push(`  command = "${cmd}"`);
  lines.push(`  publish = "${pub}"`);

  if (nodeVer) {
    lines.push("", "[build.environment]", `  NODE_VERSION = "${nodeVer}"`);
  }
  if (fnDir) {
    lines.push("", "[functions]", `  directory = "${fnDir}"`, '  node_bundler = "esbuild"');
  }
  if (edgePath && edgeFn) {
    lines.push("", "[[edge_functions]]", `  path = "${edgePath}"`, `  function = "${edgeFn}"`);
  }
  if (dev) {
    lines.push("", "[dev]", `  publish = "${pub}"`, `  port = ${devPort}`, "  autoLaunch = false");
  }
  if (previewContext) {
    lines.push(
      "",
      "[context.deploy-preview.environment]",
      '  ROBOTS_POLICY = "noindex"',
    );
  }
  if (headers) {
    lines.push(
      "",
      "[[headers]]",
      '  for = "/*"',
      "  [headers.values]",
      '    X-Frame-Options = "SAMEORIGIN"',
      '    X-Content-Type-Options = "nosniff"',
      '    Referrer-Policy = "strict-origin-when-cross-origin"',
      '    Permissions-Policy = "camera=(), microphone=(), geolocation=()"',
    );
  }
  if (cache) {
    lines.push(
      "",
      "[[headers]]",
      '  for = "/assets/*"',
      "  [headers.values]",
      '    Cache-Control = "public, max-age=31536000, immutable"',
    );
  }
  if (apiProxy) {
    lines.push(
      "",
      "[[redirects]]",
      '  from = "/api/*"',
      '  to = "/.netlify/functions/:splat"',
      "  status = 200",
    );
  }
  if (spa) {
    lines.push(
      "",
      "[[redirects]]",
      '  from = "/*"',
      '  to = "/index.html"',
      "  status = 200",
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Parse either `_redirects` lines OR `netlify.toml` `[[redirects]]` syntax into normalized rules.
 */
export function parseRedirects(raw) {
  const text = String(raw || "");
  if (/\[\[redirects\]\]/.test(text)) {
    const parsed = parseNetlifyToml(text);
    return parsed.redirects.map((r) => ({
      lineNo: r.line,
      from: String(r.from || ""),
      to: String(r.to || ""),
      status: Number(r.status || 301),
      force: Boolean(r.force),
      query: r.query || {},
      conditions: r.conditions || {},
      raw: `${r.from}  ${r.to}  ${r.status || 301}${r.force ? "!" : ""}`,
      sourceFormat: "toml",
      invalid: !r.from || !r.to,
    }));
  }

  const rules = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const tokens = trimmed.split(/\s+/);
    if (tokens.length < 2) {
      rules.push({ lineNo, invalid: true, raw: trimmed, sourceFormat: "_redirects" });
      continue;
    }
    const from = tokens[0];
    let idx = 1;
    const query = {};
    // Optional query parameter matchers appear between `from` and `to` (e.g. `/store id=:id /blog/:id 301`)
    while (idx < tokens.length - 1 && /^[a-zA-Z0-9_-]+=/.test(tokens[idx])) {
      const eq = tokens[idx].indexOf("=");
      query[tokens[idx].slice(0, eq)] = tokens[idx].slice(eq + 1);
      idx += 1;
    }
    const to = tokens[idx] || "";
    idx += 1;
    let status = 301;
    let force = false;
    if (idx < tokens.length && /^\d{3}!?$/.test(tokens[idx])) {
      force = tokens[idx].endsWith("!");
      status = Number.parseInt(tokens[idx].replace("!", ""), 10) || 301;
      idx += 1;
    }
    const conditions = {};
    while (idx < tokens.length) {
      const tok = tokens[idx];
      const eq = tok.indexOf("=");
      if (eq > 0) {
        const key = tok.slice(0, eq);
        const vals = tok.slice(eq + 1).split(",").map((v) => v.trim()).filter(Boolean);
        conditions[key] = vals;
      }
      idx += 1;
    }
    rules.push({
      lineNo,
      from,
      to,
      status,
      force,
      query,
      conditions,
      raw: trimmed,
      sourceFormat: "_redirects",
      invalid: !from || !to,
    });
  }
  return rules;
}

function matchPathPattern(pattern, reqPathname) {
  const cleanPattern = String(pattern || "").trim();
  const cleanReq = reqPathname.startsWith("/") ? reqPathname : `/${reqPathname}`;
  if (cleanPattern === "/*") {
    return { matched: true, params: { splat: cleanReq.slice(1) } };
  }
  if (cleanPattern === cleanReq) {
    return { matched: true, params: {} };
  }
  const fromParts = cleanPattern.split("/").filter(Boolean);
  const reqParts = cleanReq.split("/").filter(Boolean);
  const params = {};

  for (let i = 0; i < fromParts.length; i += 1) {
    const seg = fromParts[i];
    if (seg === "*") {
      params.splat = reqParts.slice(i).join("/");
      return { matched: true, params };
    }
    if (i >= reqParts.length) return { matched: false, params: {} };
    if (seg.startsWith(":")) {
      params[seg.slice(1)] = reqParts[i];
    } else if (seg !== reqParts[i]) {
      return { matched: false, params: {} };
    }
  }
  if (fromParts.length !== reqParts.length) return { matched: false, params: {} };
  return { matched: true, params };
}

function matchQueryParams(ruleQuery, reqQuery) {
  const extracted = {};
  for (const [key, pattern] of Object.entries(ruleQuery || {})) {
    if (!(key in reqQuery)) return { matched: false, params: {} };
    const actual = reqQuery[key];
    if (String(pattern).startsWith(":")) {
      extracted[String(pattern).slice(1)] = actual;
    } else if (String(pattern) !== actual) {
      return { matched: false, params: {} };
    }
  }
  return { matched: true, params: extracted };
}

function matchConditions(conditions, context) {
  for (const [rawKey, allowed] of Object.entries(conditions || {})) {
    const key = rawKey.toLowerCase();
    const list = (Array.isArray(allowed) ? allowed : [String(allowed)]).map((v) => v.toLowerCase());
    if (key === "country") {
      const actual = String(context.country || "").toLowerCase();
      if (!actual || !list.includes(actual)) {
        return { matched: false, reason: `Country=${allowed.join(",")} did not match (${context.country || "unset"})` };
      }
    } else if (key === "language") {
      const actual = String(context.language || "").toLowerCase();
      if (!actual || !list.includes(actual)) {
        return { matched: false, reason: `Language=${allowed.join(",")} did not match (${context.language || "unset"})` };
      }
    } else if (key === "role") {
      const actual = String(context.role || "").toLowerCase();
      if (!actual || !list.includes(actual)) {
        return { matched: false, reason: `Role=${allowed.join(",")} did not match (${context.role || "unset"})` };
      }
    }
  }
  return { matched: true, reason: null };
}

function applyRedirectTarget(to, params) {
  let out = String(to || "").replaceAll(":splat", params.splat ?? "");
  for (const [k, v] of Object.entries(params)) {
    if (k !== "splat") out = out.replaceAll(`:${k}`, v);
  }
  return out;
}

/**
 * Simulate Netlify redirect/rewrite evaluation top-to-bottom with full step trace.
 */
export function simulateRedirects(raw, requestInput = "/", options = {}) {
  const cleaned = String(requestInput || "/").trim() || "/";
  let pathname = cleaned;
  const reqQuery = {};
  const qIdx = cleaned.indexOf("?");
  if (qIdx !== -1) {
    pathname = cleaned.slice(0, qIdx) || "/";
    const sp = new URLSearchParams(cleaned.slice(qIdx + 1));
    for (const [k, v] of sp.entries()) reqQuery[k] = v;
  }
  if (!pathname.startsWith("/")) pathname = `/${pathname}`;

  const rules = parseRedirects(raw);
  const staticFileExists = Boolean(options.staticFileExists);
  const context = {
    country: options.country || "",
    language: options.language || "",
    role: options.role || "",
  };

  let winner = null;
  let staticShadowed = false;
  let sawUnconditionalCatchAll = false;
  const warnings = [];
  const trace = [];

  for (const rule of rules) {
    if (rule.invalid) {
      warnings.push(`Line ${rule.lineNo}: Invalid redirect syntax — "${rule.raw}"`);
      trace.push({ lineNo: rule.lineNo, raw: rule.raw, outcome: "INVALID", reason: "Could not parse source and destination." });
      continue;
    }

    const isUnconditionalCatchAll =
      rule.from === "/*" &&
      Object.keys(rule.query || {}).length === 0 &&
      Object.keys(rule.conditions || {}).length === 0;

    if (sawUnconditionalCatchAll) {
      warnings.push(`Line ${rule.lineNo}: Rule "${rule.from}" appears after unconditional /* catch-all and is shadowed.`);
      trace.push({ lineNo: rule.lineNo, raw: rule.raw, outcome: "SHADOWED", reason: "Shadowed by an earlier /* catch-all rule." });
      continue;
    }

    if (winner) {
      trace.push({ lineNo: rule.lineNo, raw: rule.raw, outcome: "SKIPPED", reason: `Already matched line ${winner.rule.lineNo}.` });
      if (isUnconditionalCatchAll) sawUnconditionalCatchAll = true;
      continue;
    }

    const pathMatch = matchPathPattern(rule.from, pathname);
    if (!pathMatch.matched) {
      trace.push({ lineNo: rule.lineNo, raw: rule.raw, outcome: "MISS", reason: `Path ${pathname} did not match ${rule.from}.` });
      if (isUnconditionalCatchAll) sawUnconditionalCatchAll = true;
      continue;
    }

    const queryMatch = matchQueryParams(rule.query, reqQuery);
    if (!queryMatch.matched) {
      trace.push({ lineNo: rule.lineNo, raw: rule.raw, outcome: "MISS", reason: "Query parameter constraint did not match." });
      if (isUnconditionalCatchAll) sawUnconditionalCatchAll = true;
      continue;
    }

    const condMatch = matchConditions(rule.conditions, context);
    if (!condMatch.matched) {
      trace.push({ lineNo: rule.lineNo, raw: rule.raw, outcome: "MISS", reason: condMatch.reason });
      if (isUnconditionalCatchAll) sawUnconditionalCatchAll = true;
      continue;
    }

    if (staticFileExists && !rule.force) {
      staticShadowed = true;
      trace.push({
        lineNo: rule.lineNo,
        raw: rule.raw,
        outcome: "SHADOWED_BY_FILE",
        reason: `Matched ${rule.from}, but a static file exists at ${pathname} and status ${rule.status} is not forced (! / force = true).`,
      });
      if (isUnconditionalCatchAll) sawUnconditionalCatchAll = true;
      continue;
    }

    const params = { ...pathMatch.params, ...queryMatch.params };
    const target = applyRedirectTarget(rule.to, params);
    winner = { rule, target, params };
    trace.push({
      lineNo: rule.lineNo,
      raw: rule.raw,
      outcome: "MATCH",
      reason: rule.status === 200 ? `Internal rewrite to ${target}` : `HTTP ${rule.status}${rule.force ? "!" : ""} redirect to ${target}`,
      target,
      params,
    });
    if (isUnconditionalCatchAll) sawUnconditionalCatchAll = true;
  }

  const loopDetected = Boolean(winner && winner.target === pathname);
  if (loopDetected) {
    warnings.push(`Redirect loop detected: ${pathname} resolves back to ${winner.target}.`);
  }

  return {
    requestPath: pathname,
    query: reqQuery,
    staticFileExists,
    matched: Boolean(winner),
    staticShadowed,
    loopDetected,
    winner,
    warnings,
    trace,
    ruleCount: rules.filter((r) => !r.invalid).length,
  };
}

/**
 * Convert `_redirects` lines into `netlify.toml` `[[redirects]]` blocks.
 */
export function convertRedirectsToToml(raw) {
  const rules = parseRedirects(raw).filter((r) => !r.invalid);
  if (!rules.length) return "# No valid redirect rules to convert.\n";
  return `${rules
    .map((r) => {
      const lines = ["[[redirects]]", `  from = "${r.from}"`, `  to = "${r.to}"`, `  status = ${r.status}`];
      if (r.force) lines.push("  force = true");
      const qEntries = Object.entries(r.query || {});
      if (qEntries.length) {
        const inline = qEntries.map(([k, v]) => `${k} = "${v}"`).join(", ");
        lines.push(`  query = { ${inline} }`);
      }
      const cEntries = Object.entries(r.conditions || {});
      if (cEntries.length) {
        const inline = cEntries
          .map(([k, arr]) => `${k} = [${arr.map((v) => `"${v}"`).join(", ")}]`)
          .join(", ");
        lines.push(`  conditions = { ${inline} }`);
      }
      return lines.join("\n");
    })
    .join("\n\n")}\n`;
}

/**
 * Convert `netlify.toml` `[[redirects]]` blocks into `_redirects` file lines.
 */
export function convertTomlRedirectsToFile(raw) {
  const rules = parseRedirects(raw).filter((r) => !r.invalid);
  if (!rules.length) return "# No valid [[redirects]] blocks found.\n";
  return `${rules
    .map((r) => {
      const parts = [r.from];
      for (const [k, v] of Object.entries(r.query || {})) parts.push(`${k}=${v}`);
      parts.push(r.to, `${r.status}${r.force ? "!" : ""}`);
      for (const [k, arr] of Object.entries(r.conditions || {})) {
        parts.push(`${k}=${(Array.isArray(arr) ? arr : [arr]).join(",")}`);
      }
      return parts.join("  ");
    })
    .join("\n")}\n`;
}

/**
 * Parse either `_headers` file format OR `netlify.toml` `[[headers]]` blocks.
 */
export function parseHeaders(raw) {
  const text = String(raw || "");
  if (/\[\[headers\]\]/.test(text)) {
    const parsed = parseNetlifyToml(text);
    return parsed.headers.map((h) => ({
      lineNo: h.line,
      for: h.for,
      values: Object.fromEntries(Object.entries(h.values).map(([k, meta]) => [k, meta.value])),
    }));
  }

  const blocks = [];
  let current = null;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (!/^\s/.test(rawLine) && (trimmed.startsWith("/") || /^https?:\/\//i.test(trimmed))) {
      current = { lineNo, for: trimmed, values: {} };
      blocks.push(current);
      continue;
    }
    if (current) {
      const colon = trimmed.indexOf(":");
      if (colon > 0) {
        const key = trimmed.slice(0, colon).trim();
        const val = trimmed.slice(colon + 1).trim();
        if (key) current.values[key] = val;
      }
    }
  }
  return blocks;
}

/**
 * Inspect effective HTTP response headers for a given path and grade security & caching posture.
 */
export function inspectHeaders(raw, requestPath = "/") {
  const pathname = (String(requestPath || "/").trim() || "/").split("?")[0];
  const cleanPath = pathname.startsWith("/") ? pathname : `/${pathname}`;
  const blocks = parseHeaders(raw);
  const matchedBlocks = [];
  const effectiveHeaders = {};
  const effectiveLower = {};

  for (const block of blocks) {
    if (!block.for) continue;
    const m = matchPathPattern(block.for, cleanPath);
    if (m.matched) {
      matchedBlocks.push(block);
      for (const [k, v] of Object.entries(block.values)) {
        effectiveHeaders[k] = v;
        effectiveLower[k.toLowerCase()] = v;
      }
    }
  }

  const checks = [];
  let score = 100;
  const isAsset = /\.(js|css|woff2?|png|jpe?g|webp|svg|ico)$/i.test(cleanPath) || cleanPath.startsWith("/assets/");

  const checkHeader = (name, ok, passMsg, failMsg, penalty, level = "warn") => {
    checks.push({ header: name, ok, level: ok ? "pass" : level, msg: ok ? passMsg : failMsg });
    if (!ok) score = Math.max(0, score - penalty);
  };

  const hasFrameGuard = Boolean(effectiveLower["x-frame-options"]) || /frame-ancestors/i.test(effectiveLower["content-security-policy"] || "");
  checkHeader(
    "X-Frame-Options",
    hasFrameGuard,
    `Clickjacking guard active (${effectiveLower["x-frame-options"] || "CSP frame-ancestors"}).`,
    "Missing X-Frame-Options (or CSP frame-ancestors). Set SAMEORIGIN or DENY.",
    18,
  );

  checkHeader(
    "X-Content-Type-Options",
    /nosniff/i.test(effectiveLower["x-content-type-options"] || ""),
    "MIME sniffing disabled (nosniff).",
    'Missing X-Content-Type-Options = "nosniff".',
    18,
  );

  checkHeader(
    "Referrer-Policy",
    Boolean(effectiveLower["referrer-policy"]),
    `Referrer policy set (${effectiveLower["referrer-policy"]}).`,
    'Missing Referrer-Policy (recommend "strict-origin-when-cross-origin").',
    14,
  );

  checkHeader(
    "Permissions-Policy",
    Boolean(effectiveLower["permissions-policy"]),
    "Browser feature permissions restricted.",
    "Optional: add Permissions-Policy to disable unused sensors (camera, microphone, geolocation).",
    8,
    "info",
  );

  checkHeader(
    "Content-Security-Policy",
    Boolean(effectiveLower["content-security-policy"]),
    "CSP header present.",
    "Optional: add Content-Security-Policy for defense-in-depth against XSS.",
    10,
    "info",
  );

  const cc = effectiveLower["cache-control"] || "";
  const cdnCc = effectiveLower["netlify-cdn-cache-control"] || "";
  const warnings = [];
  if (!isAsset && /immutable/i.test(cc)) {
    score = Math.max(0, score - 18);
    warnings.push(`Route ${cleanPath} looks like HTML/dynamic content, but receives \`immutable\` Cache-Control. Remove immutable on non-hashed HTML routes (use \`Netlify-CDN-Cache-Control: public, durable, max-age=3600\` for edge caching instead).`);
  }
  if (isAsset && !cc && !cdnCc) {
    warnings.push(`Static asset route ${cleanPath} has no Cache-Control rule. Consider \`public, max-age=31536000, immutable\` for fingerprinted assets.`);
  }

  return {
    requestPath: cleanPath,
    matchedCount: matchedBlocks.length,
    matchedBlocks,
    effectiveHeaders,
    score,
    grade: scoreToGrade(score),
    checks,
    warnings,
  };
}

/**
 * Build a valid Netlify Image CDN transformation URL (/.netlify/images?...).
 */
export function buildImageCdnUrl(opts = {}) {
  const src = String(opts.url || "/assets/cove-stone-idle.webp").trim() || "/assets/cove-stone-idle.webp";
  const params = new URLSearchParams();
  params.set("url", src);
  if (opts.w) params.set("w", String(opts.w).replace(/[^\d]/g, ""));
  if (opts.h) params.set("h", String(opts.h).replace(/[^\d]/g, ""));
  if (opts.fit && ["contain", "cover", "fill"].includes(opts.fit)) params.set("fit", opts.fit);
  if (opts.fm && ["avif", "webp", "jpg", "png", "gif", "blurhash"].includes(opts.fm)) params.set("fm", opts.fm);
  if (opts.q) {
    const q = Math.max(1, Math.min(100, Number.parseInt(String(opts.q), 10) || 80));
    params.set("q", String(q));
  }
  return `/.netlify/images?${params.toString()}`;
}

export {
  CACHE_PRESETS,
  DIAGNOSTIC_CATALOG,
  SCAFFOLD_TEMPLATES,
  auditEnvFile,
  buildNetlifyCacheHeaders,
  detectFrameworkFromPackageJson,
  diagnoseNetlifyError,
  explainCronSchedule,
  formatAuditMarkdown,
  generateDnsBlueprint,
  generateScaffold,
};

/**
 * Detect a project's web framework from raw or parsed package.json and generate
 * an optimal, framework-safe netlify.toml (avoiding SSR catch-all conflicts).
 */
export function buildOptimalTomlFromPackageJson(pkgInput) {
  let pkg = pkgInput;
  if (typeof pkgInput === "string") {
    try {
      pkg = JSON.parse(pkgInput);
    } catch {
      return {
        ok: false,
        error: "Invalid package.json — could not parse JSON.",
        framework: detectFrameworkFromPackageJson(null),
        toml: "",
      };
    }
  }
  const framework = detectFrameworkFromPackageJson(pkg && typeof pkg === "object" ? pkg : null);
  const scripts = pkg?.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
  const buildCommand = scripts.build ? "npm run build" : (framework.defaultCommand || "");
  const isSsrManaged = framework.isSsr && ["nextjs", "nuxt", "remix", "sveltekit", "astro"].includes(framework.id);

  const toml = generateNetlifyToml({
    publish: framework.defaultPublish || "dist",
    command: buildCommand,
    node: framework.id === "netlify-server" ? "24" : "22",
    functions: framework.id === "netlify-server" || !isSsrManaged ? "netlify/functions" : "",
    apiProxy: !isSsrManaged && framework.id !== "netlify-server",
    spa: !isSsrManaged && framework.id !== "eleventy" && framework.id !== "static",
    headers: true,
    cache: true,
    dev: true,
    previewContext: true,
  });

  return {
    ok: true,
    framework,
    toml,
    lint: lintNetlifyToml(toml),
    recommendations: [
      ...(framework.notes || []),
      isSsrManaged
        ? `Omitted manual /* -> /index.html SPA rewrite because ${framework.label} handles SSR routing natively on Netlify.`
        : "Included baseline security [[headers]], immutable /assets/* caching, and clean redirect order.",
    ],
  };
}

/**
 * Convert `_headers` lines into `netlify.toml` `[[headers]]` blocks.
 */
export function convertHeadersToToml(raw) {
  const blocks = parseHeaders(raw).filter((b) => b.for && Object.keys(b.values || {}).length);
  if (!blocks.length) return "# No valid header blocks to convert.\n";
  return `${blocks
    .map((b) => {
      const lines = ["[[headers]]", `  for = "${b.for}"`, "  [headers.values]"];
      for (const [k, v] of Object.entries(b.values)) {
        lines.push(`    ${k} = "${String(v).replaceAll('"', '\\"')}"`);
      }
      return lines.join("\n");
    })
    .join("\n\n")}\n`;
}

/**
 * Convert `netlify.toml` `[[headers]]` blocks into standalone `_headers` file syntax.
 */
export function convertTomlHeadersToFile(raw) {
  const blocks = parseHeaders(raw).filter((b) => b.for && Object.keys(b.values || {}).length);
  if (!blocks.length) return "# No valid [[headers]] blocks found.\n";
  return `${blocks
    .map((b) => {
      const lines = [b.for];
      for (const [k, v] of Object.entries(b.values)) {
        lines.push(`  ${k}: ${v}`);
      }
      return lines.join("\n");
    })
    .join("\n\n")}\n`;
}

/**
 * Extract standalone `_redirects` and `_headers` files from a `netlify.toml` configuration.
 */
export function extractSplitFiles(tomlRaw) {
  const parsed = parseNetlifyToml(tomlRaw);
  const redirectsText = parsed.redirects.length ? convertTomlRedirectsToFile(tomlRaw) : "";
  const headersText = parsed.headers.length ? convertTomlHeadersToFile(tomlRaw) : "";
  return {
    redirectCount: parsed.redirects.length,
    headerCount: parsed.headers.length,
    redirectsText,
    headersText,
  };
}

/**
 * Resolve Netlify's deploy context cascade (`[build]` + `[build.environment]` overridden by
 * `[context.<name>]` + `[context.<name>.environment]`) with key-level provenance.
 */
export function resolveContextConfig(tomlRaw, contextName = "production") {
  const parsed = parseNetlifyToml(tomlRaw);
  const target = String(contextName || "production").trim() || "production";
  const defaultContexts = ["production", "deploy-preview", "branch-deploy"];
  const explicitContexts = Object.keys(parsed.contexts || {});
  const availableContexts = [...new Set([...defaultContexts, ...explicitContexts])];
  const ctxData = parsed.contexts[target] || { values: {}, env: {} };
  const hasExplicitContext = Object.prototype.hasOwnProperty.call(parsed.contexts, target);

  const buildKeys = ["base", "command", "publish", "functions", "ignore", "edge_functions"];
  const build = {};
  const buildSources = {};
  const overriddenBuildKeys = [];

  for (const key of buildKeys) {
    const baseVal = parsed.build[key]?.value;
    const ctxVal = ctxData.values?.[key]?.value;
    if (ctxVal !== undefined) {
      build[key] = ctxVal;
      buildSources[key] = `context.${target}`;
      overriddenBuildKeys.push(key);
    } else if (baseVal !== undefined) {
      build[key] = baseVal;
      buildSources[key] = "build";
    } else if (key === "functions" && parsed.functions.directory?.value !== undefined) {
      build[key] = parsed.functions.directory.value;
      buildSources[key] = "functions";
    }
  }

  const environment = {};
  const envSources = {};
  const overriddenEnvKeys = [];

  for (const [k, meta] of Object.entries(parsed.buildEnv || {})) {
    environment[k] = meta.value;
    envSources[k] = "build.environment";
  }
  for (const [k, meta] of Object.entries(ctxData.env || {})) {
    if (k in environment) overriddenEnvKeys.push(k);
    environment[k] = meta.value;
    envSources[k] = `context.${target}.environment`;
  }

  const warnings = [];
  if (!build.publish) {
    warnings.push(`Resolved context "${target}" has no publish directory configured.`);
  }
  if (target === "deploy-preview" && !hasExplicitContext) {
    warnings.push("No [context.deploy-preview] block defined — Deploy Previews inherit exact [build] settings.");
  }
  if (target === "production" && String(environment.ROBOTS_POLICY || "").toLowerCase().includes("noindex")) {
    warnings.push('Production context resolves ROBOTS_POLICY containing "noindex" — check that preview noindex rules are scoped to [context.deploy-preview].');
  }
  for (const [k, v] of Object.entries(environment)) {
    const strVal = String(v ?? "");
    for (const pat of SECRET_PATTERNS) {
      if (pat.re.test(strVal)) {
        warnings.push(`Resolved env key \`${k}\` matches ${pat.name}. Never commit secrets into netlify.toml.`);
      }
    }
  }

  return {
    context: target,
    availableContexts,
    hasExplicitContext,
    build,
    buildSources,
    environment,
    envSources,
    overriddenBuildKeys,
    overriddenEnvKeys,
    warnings,
  };
}

/**
 * Simulate a list of test paths against the same redirect ruleset at once.
 */
export function simulateRedirectsBatch(raw, paths = [], options = {}) {
  const list = (Array.isArray(paths) ? paths : String(paths || "").split(/\r?\n/))
    .map((p) => String(p || "").trim())
    .filter(Boolean);
  const rows = list.map((testPath) => {
    const res = simulateRedirects(raw, testPath, options);
    return {
      path: testPath,
      matched: res.matched,
      staticShadowed: res.staticShadowed,
      loopDetected: res.loopDetected,
      lineNo: res.winner?.rule?.lineNo ?? null,
      status: res.winner?.rule?.status ?? null,
      force: Boolean(res.winner?.rule?.force),
      target: res.winner?.target ?? null,
      params: res.winner?.params ?? {},
    };
  });
  return {
    total: rows.length,
    matchedCount: rows.filter((r) => r.matched).length,
    loopCount: rows.filter((r) => r.loopDetected).length,
    rows,
  };
}

export const CoveToolsEngine = {
  parseNetlifyToml,
  lintNetlifyToml,
  autoFixNetlifyToml,
  generateNetlifyToml,
  resolveContextConfig,
  extractSplitFiles,
  parseRedirects,
  simulateRedirects,
  simulateRedirectsBatch,
  convertRedirectsToToml,
  convertTomlRedirectsToFile,
  parseHeaders,
  inspectHeaders,
  convertHeadersToToml,
  convertTomlHeadersToFile,
  buildNetlifyCacheHeaders,
  auditEnvFile,
  explainCronSchedule,
  generateDnsBlueprint,
  buildOptimalTomlFromPackageJson,
  buildImageCdnUrl,
  diagnoseNetlifyError,
  detectFrameworkFromPackageJson,
  formatAuditMarkdown,
  generateScaffold,
  CACHE_PRESETS,
  DIAGNOSTIC_CATALOG,
  SCAFFOLD_TEMPLATES,
};

if (typeof globalThis !== "undefined") {
  globalThis.CoveToolsEngine = CoveToolsEngine;
}
