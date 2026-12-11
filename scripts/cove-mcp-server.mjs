#!/usr/bin/env node
/**
 * Cove MCP Server (zero-dependency JSON-RPC 2.0 stdio Model Context Protocol server).
 *
 * Exposes 14 deterministic Netlify tools + 2 live knowledge resources to AI coding agents
 * (Antigravity AGY, Claude Code, Cursor, Hermes, OpenCode):
 *   Tools:
 *     - cove_lint_toml
 *     - cove_resolve_context
 *     - cove_detect_framework
 *     - cove_simulate_redirects
 *     - cove_inspect_headers
 *     - cove_build_cache_headers
 *     - cove_audit_env
 *     - cove_explain_cron
 *     - cove_diagnose_error
 *     - cove_scaffold_code
 *     - cove_check_live_url
 *     - cove_check_dns
 *     - cove_search_knowledge
 *     - cove_audit_repo
 *   Resources:
 *     - cove://knowledge/netlify-ai.md
 *     - cove://knowledge/index.json
 *
 * Usage:
 *   node scripts/cove-mcp-server.mjs
 */
import readline from "node:readline";
import {
  SCAFFOLD_TEMPLATES,
  auditEnvFile,
  autoFixNetlifyToml,
  buildNetlifyCacheHeaders,
  buildOptimalTomlFromPackageJson,
  convertHeadersToToml,
  convertRedirectsToToml,
  convertTomlHeadersToFile,
  convertTomlRedirectsToFile,
  diagnoseNetlifyError,
  explainCronSchedule,
  extractSplitFiles,
  formatAuditMarkdown,
  generateScaffold,
  inspectHeaders,
  lintNetlifyToml,
  resolveContextConfig,
  simulateRedirects,
  simulateRedirectsBatch,
} from "../public/tools-engine.js";
import { loadCachedSources, readCommunityGuide, searchKnowledge } from "../netlify/server/lib/knowledge.js";
import { probeLiveUrl } from "../netlify/server/lib/url-probe.js";
import { inspectNetlifyDns } from "../netlify/server/lib/dns-probe.js";
import { auditRepo } from "./cove-audit.mjs";

const SERVER_INFO = {
  name: "cove-netlify-tools",
  version: "0.3.0",
};

const RESOURCES = [
  {
    uri: "cove://knowledge/netlify-ai.md",
    name: "Community Netlify AI Guide",
    description: "Verified CLI claims and source-backed 2026 Netlify platform notes.",
    mimeType: "text/markdown",
  },
  {
    uri: "cove://knowledge/index.json",
    name: "Official Netlify Source Cache Index",
    description: "Status, URLs, and fetch timestamps for all 30 cached official Netlify docs.",
    mimeType: "application/json",
  },
];

const TOOLS = [
  {
    name: "cove_lint_toml",
    description: "Parse, score (0-100), and lint a netlify.toml file for syntax errors, shadowed redirects, loops, EOL Node, invalid node_bundler, incomplete edge_functions, immutable HTML caching, and hardcoded secrets. Set fix=true to also return auto-fixed TOML.",
    inputSchema: {
      type: "object",
      properties: {
        toml: { type: "string", description: "Raw netlify.toml content" },
        fix: { type: "boolean", description: "Include deterministic auto-fix output" },
      },
      required: ["toml"],
    },
  },
  {
    name: "cove_resolve_context",
    description: "Resolve Netlify deploy context inheritance ([build] + [build.environment] overridden by [context.<name>] and [context.<name>.environment]) with key-level provenance and optional _redirects/_headers extraction.",
    inputSchema: {
      type: "object",
      properties: {
        toml: { type: "string", description: "Raw netlify.toml content" },
        context: { type: "string", description: "Deploy context name (production, deploy-preview, branch-deploy, or custom branch)" },
        includeSplit: { type: "boolean", description: "Also extract standalone _redirects and _headers file contents" },
      },
      required: ["toml"],
    },
  },
  {
    name: "cove_simulate_redirects",
    description: "Simulate Netlify _redirects or [[redirects]] TOML rules top-to-bottom for a single path or a batch paths[] array with splats, named params, query strings, Country/Language/Role conditions, static-file shadowing, and optional TOML/_redirects conversion.",
    inputSchema: {
      type: "object",
      properties: {
        rules: { type: "string", description: "Raw _redirects or netlify.toml [[redirects]] text" },
        path: { type: "string", description: "Incoming request path (e.g. /api/users/42 or /shop?id=7)" },
        paths: { type: "array", items: { type: "string" }, description: "Optional array of paths for batch matrix simulation" },
        staticFileExists: { type: "boolean", description: "Simulate whether a static file exists at path" },
        country: { type: "string", description: "Two-letter country code for Country= condition checks" },
        language: { type: "string", description: "Language code for Language= condition checks" },
        role: { type: "string", description: "Role name for Role= condition checks" },
        convertTo: { type: "string", enum: ["toml", "_redirects"], description: "Optional format conversion" },
      },
      required: ["rules"],
    },
  },
  {
    name: "cove_inspect_headers",
    description: "Evaluate _headers or netlify.toml [[headers]] rules for a URL path, merge effective response headers, grade security and caching posture, and optionally convert between _headers and TOML.",
    inputSchema: {
      type: "object",
      properties: {
        headers: { type: "string", description: "Raw _headers or netlify.toml [[headers]] text" },
        path: { type: "string", description: "Route path to inspect (e.g. /, /index.html, /assets/app.js)" },
        convertTo: { type: "string", enum: ["toml", "_headers"], description: "Optional bidirectional format conversion" },
      },
      required: ["headers", "path"],
    },
  },
  {
    name: "cove_build_cache_headers",
    description: "Generate and validate Netlify 2026 Cache-Control, Netlify-CDN-Cache-Control (durable, s-maxage, stale-while-revalidate), Cache-Tag, Netlify-Vary headers, TOML config, and @netlify/functions purgeCache() code.",
    inputSchema: {
      type: "object",
      properties: {
        route: { type: "string", description: "Target route glob (e.g. /blog/* or /api/catalog/*)" },
        browserMaxAge: { type: "number", description: "Browser Cache-Control max-age seconds (recommend 0 for dynamic routes)" },
        cdnMaxAge: { type: "number", description: "Netlify edge s-maxage seconds" },
        swr: { type: "number", description: "stale-while-revalidate seconds" },
        durable: { type: "boolean", description: "Store in Netlify global Durable Cache" },
        cacheTags: { type: "string", description: "Comma-separated Cache-Tag names for on-demand purgeCache()" },
        varyQuery: { type: "string", description: "Comma-separated query params for Netlify-Vary" },
        varyHeader: { type: "string", description: "Comma-separated headers for Netlify-Vary" },
        varyCookie: { type: "string", description: "Comma-separated cookies for Netlify-Vary" },
        varyCountry: { type: "string", description: "Comma-separated country codes for Netlify-Vary" },
        privateNoStore: { type: "boolean", description: "Disable shared CDN caching (private, no-store)" },
      },
    },
  },
  {
    name: "cove_audit_env",
    description: "Audit a .env file locally for client-exposed secrets (VITE_/NEXT_PUBLIC_*), Netlify Secrets Scanner collisions, reserved Netlify system vars, and generate masked netlify env:set CLI commands without echoing secret values.",
    inputSchema: {
      type: "object",
      properties: {
        env: { type: "string", description: "Raw .env contents" },
        context: { type: "string", description: "Target Netlify deploy context for generated CLI commands (default production)" },
      },
      required: ["env"],
    },
  },
  {
    name: "cove_diagnose_error",
    description: "Deterministically diagnose a Netlify build log, deploy failure, HTTP status issue, or function stack trace and return root cause, fix snippets, and official doc links.",
    inputSchema: {
      type: "object",
      properties: {
        log: { type: "string", description: "Pasted Netlify error message, build log excerpt, or stack trace" },
      },
      required: ["log"],
    },
  },
  {
    name: "cove_scaffold_code",
    description: `Generate copy-ready 2026 Netlify starter code for: ${SCAFFOLD_TEMPLATES.map((t) => t.id).join(", ")}.`,
    inputSchema: {
      type: "object",
      properties: {
        template: { type: "string", enum: SCAFFOLD_TEMPLATES.map((t) => t.id), description: "Scaffold template ID" },
        name: { type: "string", description: "Function, server, or form identifier" },
        route: { type: "string", description: "URL path, cron schedule, or event name" },
        lang: { type: "string", enum: ["js", "ts"], description: "Output language (js or ts)" },
      },
      required: ["template"],
    },
  },
  {
    name: "cove_check_live_url",
    description: "Run an SSRF-hardened read-only HTTPS probe against a public site URL to inspect live headers, detect Netlify Edge CDN, grade security headers, and optionally check robots.txt / sitemap.xml / llms.txt.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Public https:// URL to probe" },
        checkDiscovery: { type: "boolean", description: "Also check /robots.txt, /sitemap.xml, and /llms.txt" },
      },
      required: ["url"],
    },
  },
  {
    name: "cove_detect_framework",
    description: "Detect a project's web framework from package.json and generate an optimal, framework-safe netlify.toml (avoiding SSR catch-all conflicts for Next.js, Nuxt, Remix, SvelteKit, and Astro SSR).",
    inputSchema: {
      type: "object",
      properties: {
        packageJson: { type: "string", description: "Raw package.json JSON content" },
      },
      required: ["packageJson"],
    },
  },
  {
    name: "cove_explain_cron",
    description: "Validate and explain a Netlify Scheduled Function 5-field UTC cron expression (or @hourly/@daily/@weekly shorthand) and compute the next 5 UTC execution timestamps.",
    inputSchema: {
      type: "object",
      properties: {
        expression: { type: "string", description: "5-field UTC cron expression or alias (e.g. '0 */6 * * *' or '@daily')" },
        count: { type: "number", description: "Number of upcoming UTC run timestamps (1-10, default 5)" },
      },
      required: ["expression"],
    },
  },
  {
    name: "cove_check_dns",
    description: "Run an SSRF-safe read-only public DNS & Let's Encrypt CAA audit for a custom domain to verify Netlify Load Balancer (75.2.60.5), *.netlify.app CNAME, Netlify NS1 nameservers, and SSL CAA readiness.",
    inputSchema: {
      type: "object",
      properties: {
        domain: { type: "string", description: "Public domain name (e.g. example.com or www.example.com)" },
        siteSlug: { type: "string", description: "Optional Netlify site slug for recommended CNAME blueprint" },
      },
      required: ["domain"],
    },
  },
  {
    name: "cove_search_knowledge",
    description: "Search Cove's grounded Netlify knowledge base (14 verified CLI claims and 30 cached official 2026 Netlify docs including AI Gateway, Agent Runners, Database, Server, Async Workloads, Functions, Blobs, Image CDN, Redirects, Secrets Controller, DNS/SSL).",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query (e.g. 'ai gateway', 'redirects', 'database migrations', 'secrets scanning')" },
        limit: { type: "number", description: "Max matches (1-20, default 8)" },
      },
    },
  },
  {
    name: "cove_audit_repo",
    description: "Run a read-only Cove repository audit on a local Netlify project directory (detects framework, checks netlify.toml, redirects trace, headers security grade, robots.txt, sitemap.xml, llms.txt, and index.html accessibility/SEO).",
    inputSchema: {
      type: "object",
      properties: {
        targetDir: { type: "string", description: "Path to local repository directory (defaults to current working directory)" },
        testPath: { type: "string", description: "Path to trace against redirects (default /api/health)" },
        headersPath: { type: "string", description: "Path to inspect effective headers (default /)" },
        markdown: { type: "boolean", description: "Also include formatted PR-ready Markdown summary" },
      },
    },
  },
];

export async function dispatchMcpRequest(msg) {
  if (!msg || typeof msg !== "object") return null;
  const { id, method, params = {} } = msg;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return null;
  }

  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params.protocolVersion || "2024-11-05",
        serverInfo: SERVER_INFO,
        capabilities: { tools: {}, resources: {} },
      },
    };
  }

  if (method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (method === "resources/list") {
    return { jsonrpc: "2.0", id, result: { resources: RESOURCES } };
  }

  if (method === "resources/read") {
    const uri = params?.uri;
    if (uri === "cove://knowledge/netlify-ai.md") {
      const text = await readCommunityGuide();
      return { jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "text/markdown", text }] } };
    }
    if (uri === "cove://knowledge/index.json") {
      const idx = await loadCachedSources();
      return { jsonrpc: "2.0", id, result: { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(idx, null, 2) }] } };
    }
    return { jsonrpc: "2.0", id, error: { code: -32602, message: `Unknown resource URI: ${uri}` } };
  }

  if (method === "tools/list") {
    return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  }

  if (method === "tools/call") {
    const name = params?.name;
    const args = params?.arguments || {};
    try {
      let data;
      if (name === "cove_lint_toml") {
        const toml = String(args.toml || "");
        data = { ...lintNetlifyToml(toml), ...(args.fix ? { autoFix: autoFixNetlifyToml(toml) } : {}) };
      } else if (name === "cove_resolve_context") {
        const toml = String(args.toml || "");
        data = {
          ...resolveContextConfig(toml, String(args.context || "production")),
          ...(args.includeSplit ? { split: extractSplitFiles(toml) } : {}),
        };
      } else if (name === "cove_simulate_redirects") {
        const rules = String(args.rules || "");
        const simOpts = {
          staticFileExists: Boolean(args.staticFileExists),
          country: args.country || "",
          language: args.language || "",
          role: args.role || "",
        };
        const sim = simulateRedirects(rules, String(args.path || "/"), simOpts);
        const batch = Array.isArray(args.paths) && args.paths.length
          ? simulateRedirectsBatch(rules, args.paths.slice(0, 30), simOpts)
          : null;
        const converted =
          args.convertTo === "toml"
            ? convertRedirectsToToml(rules)
            : args.convertTo === "_redirects"
              ? convertTomlRedirectsToFile(rules)
              : null;
        data = { ...sim, ...(batch ? { batch } : {}), ...(converted !== null ? { converted } : {}) };
      } else if (name === "cove_inspect_headers") {
        const headersText = String(args.headers || "");
        const converted =
          args.convertTo === "toml"
            ? convertHeadersToToml(headersText)
            : args.convertTo === "_headers"
              ? convertTomlHeadersToFile(headersText)
              : null;
        data = {
          ...inspectHeaders(headersText, String(args.path || "/")),
          ...(converted !== null ? { converted } : {}),
        };
      } else if (name === "cove_build_cache_headers") {
        data = buildNetlifyCacheHeaders(args);
      } else if (name === "cove_audit_env") {
        data = auditEnvFile(String(args.env || ""), { context: String(args.context || "production") });
      } else if (name === "cove_detect_framework") {
        data = buildOptimalTomlFromPackageJson(args.packageJson ?? "");
      } else if (name === "cove_explain_cron") {
        data = explainCronSchedule(String(args.expression || ""), { count: Number(args.count) || 5 });
      } else if (name === "cove_check_dns") {
        data = await inspectNetlifyDns(String(args.domain || ""), { siteSlug: String(args.siteSlug || "") });
      } else if (name === "cove_diagnose_error") {
        data = diagnoseNetlifyError(String(args.log || ""));
      } else if (name === "cove_scaffold_code") {
        data = generateScaffold(String(args.template || "function-v2"), {
          name: args.name,
          route: args.route,
          lang: args.lang,
        });
      } else if (name === "cove_check_live_url") {
        data = await probeLiveUrl(String(args.url || ""), { checkDiscovery: Boolean(args.checkDiscovery) });
      } else if (name === "cove_search_knowledge") {
        data = await searchKnowledge({ query: String(args.query || ""), limit: Math.min(20, Number(args.limit) || 8) });
      } else if (name === "cove_audit_repo") {
        const report = auditRepo(String(args.targetDir || "."), {
          testPath: args.testPath || "/api/health",
          headersPath: args.headersPath || "/",
          fix: false,
        });
        data = args.markdown ? { ...report, markdown: formatAuditMarkdown(report) } : report;
      } else {
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Unknown tool: ${name}` },
        };
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: err.message || "Tool execution failed." }],
        },
      };
    }
  }

  if (id === undefined || id === null) return null;
  return {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  process.stdout.on("error", (err) => {
    if (err?.code === "EPIPE") process.exit(0);
  });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg;
    try {
      msg = JSON.parse(trimmed);
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
      return;
    }
    const response = await dispatchMcpRequest(msg);
    if (response) {
      process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  });
}
