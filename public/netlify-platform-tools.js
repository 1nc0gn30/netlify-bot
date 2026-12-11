/**
 * Cove 2026 Netlify Platform Tools — Edge Caching Configurator & .env Secret-Safe Auditor.
 *
 * Pure zero-dependency ES module shared across browser Workbench, HTTP API, CLI, and MCP.
 * Note: auditEnvFile() inspects variable metadata & patterns locally and NEVER echoes raw
 * secret values into findings or generated CLI commands.
 */

const CLIENT_PUBLIC_PREFIXES = [
  "VITE_",
  "NEXT_PUBLIC_",
  "PUBLIC_",
  "NUXT_PUBLIC_",
  "REACT_APP_",
  "GATSBY_",
  "ASTRO_PUBLIC_",
  "EXPO_PUBLIC_",
];

const SECRET_NAME_RE =
  /(?:^|_)(?:SECRET|PRIVATE|SERVICE_ROLE|PASSWORD|PASSWD|TOKEN|API_KEY|APIKEY|AUTH_KEY|SIGNING_KEY|WEBHOOK_SECRET|ENCRYPTION_KEY|SESSION_SECRET|DATABASE_URL|POSTGRES_URL|REDIS_URL|MONGO_URI|STRIPE_SECRET|JWT_SECRET|ACCESS_KEY)(?:$|_)/i;

const SECRET_VALUE_PATTERNS = [
  { name: "Anthropic API key", re: /sk-ant-api03-[A-Za-z0-9_-]{16,}/ },
  { name: "OpenAI API key", re: /sk-(?:proj-)?[A-Za-z0-9_-]{24,}/ },
  { name: "OpenRouter key", re: /sk-or-v1-[a-f0-9]{24,}/i },
  { name: "Netlify personal token", re: /\bnfp_[A-Za-z0-9]{20,}\b/ },
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Stripe live secret key", re: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
  { name: "Database connection URI", re: /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^/\s:@]+:[^@\s]+@/i },
  { name: "PEM private key", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
];

const RESERVED_NETLIFY_VARS = new Set([
  "NETLIFY",
  "BUILD_ID",
  "CONTEXT",
  "REPOSITORY_URL",
  "BRANCH",
  "HEAD",
  "COMMIT_REF",
  "CACHED_COMMIT_REF",
  "PULL_REQUEST",
  "REVIEW_ID",
  "URL",
  "DEPLOY_URL",
  "DEPLOY_PRIME_URL",
  "DEPLOY_ID",
  "SITE_NAME",
  "SITE_ID",
  "NETLIFY_IMAGES_CDN_DOMAIN",
]);

function scoreToGrade(score) {
  if (score >= 95) return "A+";
  if (score >= 88) return "A";
  if (score >= 76) return "B";
  if (score >= 62) return "C";
  if (score >= 45) return "D";
  return "F";
}

export const CACHE_PRESETS = [
  {
    id: "swr-durable",
    label: "Durable Edge SWR (ISR)",
    desc: "Revalidate browser every request, cache at Netlify global durable edge for 1h + serve stale for 24h while revalidating.",
    route: "/blog/*",
    browserMaxAge: 0,
    browserMustRevalidate: true,
    cdnMaxAge: 3600,
    swr: 86400,
    durable: true,
    cacheTags: "blog, posts",
    varyQuery: "page,sort",
    varyHeader: "",
    varyCookie: "",
    varyCountry: "",
    privateNoStore: false,
  },
  {
    id: "durable-api",
    label: "Cached JSON API",
    desc: "Fast edge-cached API endpoint with fine-grained Cache-Tag invalidation and query-string cache keys.",
    route: "/api/catalog/*",
    browserMaxAge: 0,
    browserMustRevalidate: true,
    cdnMaxAge: 600,
    swr: 3600,
    durable: true,
    cacheTags: "api, catalog",
    varyQuery: "category,limit",
    varyHeader: "Accept",
    varyCookie: "",
    varyCountry: "",
    privateNoStore: false,
  },
  {
    id: "geo-vary",
    label: "Geo / Locale Personalized",
    desc: "Cache distinct regional variants at the edge using Netlify-Vary on country and language headers.",
    route: "/pricing",
    browserMaxAge: 0,
    browserMustRevalidate: true,
    cdnMaxAge: 1800,
    swr: 43200,
    durable: true,
    cacheTags: "pricing",
    varyQuery: "",
    varyHeader: "Accept-Language",
    varyCookie: "",
    varyCountry: "us,gb,de,jp",
    privateNoStore: false,
  },
  {
    id: "immutable-assets",
    label: "Hashed Static Assets",
    desc: "Long-lived immutable browser + CDN caching strictly for fingerprinted /assets/* bundles.",
    route: "/assets/*",
    browserMaxAge: 31536000,
    browserMustRevalidate: false,
    cdnMaxAge: 31536000,
    swr: 0,
    durable: false,
    cacheTags: "",
    varyQuery: "",
    varyHeader: "",
    varyCookie: "",
    varyCountry: "",
    privateNoStore: false,
    immutable: true,
  },
  {
    id: "private-auth",
    label: "Private / Auth Route",
    desc: "Disable shared CDN caching completely for user-specific dashboard or session endpoints.",
    route: "/api/account/*",
    browserMaxAge: 0,
    browserMustRevalidate: false,
    cdnMaxAge: 0,
    swr: 0,
    durable: false,
    cacheTags: "",
    varyQuery: "",
    varyHeader: "",
    varyCookie: "",
    varyCountry: "",
    privateNoStore: true,
  },
];

function cleanCsvList(val) {
  const arr = Array.isArray(val) ? val : String(val || "").split(",");
  return arr.map((s) => String(s || "").trim()).filter(Boolean);
}

/**
 * Deterministically generate & validate Netlify 2026 Cache-Control, Netlify-CDN-Cache-Control,
 * Cache-Tag, Netlify-Vary headers, TOML config, and @netlify/functions purgeCache() code.
 */
export function buildNetlifyCacheHeaders(opts = {}) {
  const route = String(opts.route || "/blog/*").trim() || "/*";
  const isAsset = /\.(js|css|woff2?|png|jpe?g|webp|avif|svg|ico)$/i.test(route) || route.startsWith("/assets/");
  const privateNoStore = Boolean(opts.privateNoStore);
  const immutable = Boolean(opts.immutable);
  const browserMaxAge = Math.max(0, Number.parseInt(String(opts.browserMaxAge ?? 0), 10) || 0);
  const browserMustRevalidate = opts.browserMustRevalidate !== false;
  const cdnMaxAge = Math.max(0, Number.parseInt(String(opts.cdnMaxAge ?? 3600), 10) || 0);
  const swr = Math.max(0, Number.parseInt(String(opts.swr ?? 86400), 10) || 0);
  const durable = Boolean(opts.durable);

  const tags = cleanCsvList(opts.cacheTags).map((t) => t.replace(/[^a-zA-Z0-9._:-]/g, ""));
  const varyQuery = cleanCsvList(opts.varyQuery);
  const varyHeader = cleanCsvList(opts.varyHeader);
  const varyCookie = cleanCsvList(opts.varyCookie);
  const varyCountry = cleanCsvList(opts.varyCountry).map((c) => c.toLowerCase());

  const headers = {};
  const warnings = [];
  const notes = [];

  if (privateNoStore) {
    headers["Cache-Control"] = "private, no-store, max-age=0";
    headers["Netlify-CDN-Cache-Control"] = "no-store";
    notes.push("Shared edge caching is disabled; every request executes fresh against your origin or Function.");
    if (durable) {
      warnings.push("`durable` cannot be combined with `private` / `no-store`. Omitted durable directive.");
    }
    if (tags.length) {
      warnings.push("`Cache-Tag` has no effect when caching is disabled with `no-store`.");
    }
  } else {
    const browserParts = ["public", `max-age=${browserMaxAge}`];
    if (immutable) browserParts.push("immutable");
    else if (browserMustRevalidate || browserMaxAge === 0) browserParts.push("must-revalidate");
    headers["Cache-Control"] = browserParts.join(", ");

    if (!isAsset && immutable) {
      warnings.push(`Route "${route}" does not look like a hashed static asset — avoid \`immutable\` on HTML or API routes so atomic deploys take effect immediately.`);
    }
    if (!isAsset && browserMaxAge > 300) {
      warnings.push(`Browser max-age=${browserMaxAge}s on "${route}" prevents browsers from seeing instant Cache-Tag purges until expiry. Prefer \`browserMaxAge = 0\` + \`Netlify-CDN-Cache-Control\`.`);
    }

    const cdnParts = ["public"];
    if (durable) cdnParts.push("durable");
    cdnParts.push(`s-maxage=${cdnMaxAge}`);
    if (swr > 0) cdnParts.push(`stale-while-revalidate=${swr}`);
    if (immutable) cdnParts.push("immutable");
    headers["Netlify-CDN-Cache-Control"] = cdnParts.join(", ");

    if (durable) {
      notes.push("`durable` stores cached responses in Netlify's global persistent Durable Cache layer shared across edge POPs.");
    }
    if (swr > 0) {
      notes.push(`Edge serves cached responses up to ${swr}s past expiry while refreshing asynchronously in the background.`);
    }

    if (tags.length) {
      headers["Cache-Tag"] = tags.join(",");
      notes.push(`Use purgeCache({ tags: ${JSON.stringify(tags)} }) from @netlify/functions for instant global invalidation.`);
    }

    const varyDirectives = [];
    if (varyQuery.length) varyDirectives.push(`query=${varyQuery.join("|")}`);
    if (varyHeader.length) varyDirectives.push(`header=${varyHeader.join("|")}`);
    if (varyCookie.length) varyDirectives.push(`cookie=${varyCookie.join("|")}`);
    if (varyCountry.length) varyDirectives.push(`country=${varyCountry.join("|")}`);
    if (varyDirectives.length) {
      headers["Netlify-Vary"] = varyDirectives.join(",");
      notes.push("`Netlify-Vary` segments the edge cache key without breaking browser caching.");
    }
  }

  const tomlLines = [
    "[[headers]]",
    `  for = "${route}"`,
    "  [headers.values]",
    ...Object.entries(headers).map(([k, v]) => `    ${k} = "${v}"`),
  ];

  const headersFileLines = [
    route,
    ...Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`),
  ];

  const purgeTags = tags.length ? tags : ["blog"];
  const purgeCode = `import { purgeCache } from "@netlify/functions";

export default async (req) => {
  await purgeCache({
    tags: ${JSON.stringify(purgeTags)},
  });
  return Response.json({ purged: ${JSON.stringify(purgeTags)}, at: new Date().toISOString() });
};

export const config = { path: "/api/revalidate" };
`;

  const responseCode = `// Return directly from a Netlify Function v2 or Netlify Server route:
return new Response(body, {
  headers: ${JSON.stringify(headers, null, 2)},
});
`;

  return {
    route,
    headers,
    warnings,
    notes,
    tomlSnippet: `${tomlLines.join("\n")}\n`,
    headersFileSnippet: `${headersFileLines.join("\n")}\n`,
    purgeCode,
    responseCode,
  };
}

/**
 * Audit a `.env` file deterministically for Netlify Secrets Scanner collisions,
 * client-exposed private credentials, reserved Netlify system variables, and CLI import hygiene.
 * Never returns raw secret values in findings or generated CLI commands.
 */
export function auditEnvFile(rawEnv = "", opts = {}) {
  const context = String(opts.context || "production").trim() || "production";
  const lines = String(rawEnv || "").split(/\r?\n/);
  const seen = new Map();
  const variables = [];
  const issues = [];
  let score = 100;

  const push = (level, code, line, key, msg, penalty = 0) => {
    issues.push({ level, code, line, key, msg });
    score = Math.max(0, score - penalty);
  };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const cleanLine = trimmed.replace(/^export\s+/, "");
    const eq = cleanLine.indexOf("=");
    if (eq === -1) {
      push("error", "INVALID_ENV_LINE", lineNo, null, `Line ${lineNo}: Missing '=' separator in "${cleanLine.slice(0, 40)}".`, 12);
      continue;
    }

    const key = cleanLine.slice(0, eq).trim();
    const rawVal = cleanLine.slice(eq + 1).trim();

    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      push("error", "INVALID_KEY_SYNTAX", lineNo, key, `Line ${lineNo}: Invalid environment variable name "${key}". Use A-Z, 0-9, and underscores.`, 15);
      continue;
    }

    if (seen.has(key)) {
      push("warn", "DUPLICATE_KEY", lineNo, key, `Line ${lineNo}: Duplicate key \`${key}\` (first defined on line ${seen.get(key)}). Later value silently overwrites earlier value.`, 8);
    } else {
      seen.set(key, lineNo);
    }

    const isQuoted =
      (rawVal.startsWith('"') && rawVal.endsWith('"') && rawVal.length >= 2) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'") && rawVal.length >= 2);
    const value = isQuoted ? rawVal.slice(1, -1) : rawVal;

    if (!isQuoted && rawVal && (/\s/.test(rawVal) || rawVal.includes("#"))) {
      push("info", "UNQUOTED_SPECIAL_CHARS", lineNo, key, `Line ${lineNo}: \`${key}\` has unquoted spaces or '#' — wrap value in double quotes to prevent shell/dotenv truncation.`, 3);
    }

    const isClientPublic = CLIENT_PUBLIC_PREFIXES.some((prefix) => key.startsWith(prefix));
    const secretNameMatch = SECRET_NAME_RE.test(key);
    const matchedValPattern = SECRET_VALUE_PATTERNS.find((p) => p.re.test(value)) || null;
    const isSecretLike = Boolean(secretNameMatch || matchedValPattern);

    if (!value) {
      push("info", "EMPTY_VALUE", lineNo, key, `Line ${lineNo}: \`${key}\` has an empty value.`, 2);
    }

    if (RESERVED_NETLIFY_VARS.has(key)) {
      push("warn", "RESERVED_NETLIFY_VAR", lineNo, key, `Line ${lineNo}: \`${key}\` is a read-only Netlify system variable set automatically during builds. Do not override it in dashboard env vars.`, 10);
    }

    if (isClientPublic && isSecretLike) {
      const reason = matchedValPattern
        ? `value matches ${matchedValPattern.name}`
        : `name contains sensitive suffix while using public client prefix`;
      push(
        "error",
        "CLIENT_EXPOSED_SECRET",
        lineNo,
        key,
        `Line ${lineNo}: \`${key}\` uses a browser-exposed framework prefix (${reason}). Frontend bundles inline this value into public JS and Netlify Secrets Scanning will fail the deploy. Rename without the public prefix and call it from a Netlify Function instead.`,
        28,
      );
    } else if (matchedValPattern) {
      push(
        "info",
        "SECRET_SHOULD_USE_SECRET_FLAG",
        lineNo,
        key,
        `Line ${lineNo}: \`${key}\` matches ${matchedValPattern.name}. Store with \`netlify env:set ${key} --secret\` so Netlify masks it in UI and build logs.`,
        0,
      );
    }

    variables.push({
      line: lineNo,
      key,
      scope: isClientPublic ? "client" : "server",
      isSecretLike,
      isReserved: RESERVED_NETLIFY_VARS.has(key),
      hasValue: Boolean(value),
      valueLength: value.length,
    });
  }

  // Dedupe by last occurrence for CLI command generation
  const latestByKey = new Map();
  for (const v of variables) latestByKey.set(v.key, v);

  const cliCommands = [];
  const omitCandidates = [];
  for (const v of latestByKey.values()) {
    if (v.isReserved) continue;
    if (v.scope === "client" && !v.isSecretLike) {
      omitCandidates.push(v.key);
    }
    const secretFlag = v.isSecretLike ? " --secret" : "";
    const ctxFlag = context && context !== "all" ? ` --context ${context}` : "";
    cliCommands.push(`netlify env:set ${v.key} "<paste-value>"${secretFlag}${ctxFlag}`);
  }

  const hasError = issues.some((i) => i.level === "error");
  return {
    ok: !hasError,
    score,
    grade: scoreToGrade(score),
    context,
    totalVars: latestByKey.size,
    secretVarsCount: [...latestByKey.values()].filter((v) => v.isSecretLike).length,
    clientVarsCount: [...latestByKey.values()].filter((v) => v.scope === "client").length,
    variables,
    issues,
    cliCommands,
    omitKeysHint: omitCandidates.length
      ? `SECRETS_SCAN_OMIT_KEYS = "${omitCandidates.join(",")}"`
      : null,
  };
}
