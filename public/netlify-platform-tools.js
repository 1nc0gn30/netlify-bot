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

/* =========================================================
   Netlify Scheduled Functions — UTC Cron Explainer & Next Runs
   ========================================================= */
const CRON_ALIASES = {
  "@hourly": "0 * * * *",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@weekly": "0 0 * * 0",
  "@monthly": "0 0 1 * *",
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
};

const DOW_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function parseCronField(field, min, max, { wrapSunday = false } = {}) {
  const values = new Set();
  const parts = String(field || "").split(",");
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) return { ok: false, error: `Empty segment in "${field}"` };
    const [rangeRaw, stepRaw] = trimmed.split("/");
    let step = 1;
    if (stepRaw !== undefined) {
      if (!/^\d+$/.test(stepRaw) || Number.parseInt(stepRaw, 10) <= 0) {
        return { ok: false, error: `Invalid step "/${stepRaw}" in "${field}"` };
      }
      step = Number.parseInt(stepRaw, 10);
    }
    let start = min;
    let end = max;
    if (rangeRaw !== "*") {
      if (rangeRaw.includes("-")) {
        const [a, b] = rangeRaw.split("-");
        if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) {
          return { ok: false, error: `Invalid range "${rangeRaw}"` };
        }
        start = Number.parseInt(a, 10);
        end = Number.parseInt(b, 10);
      } else if (/^\d+$/.test(rangeRaw)) {
        start = Number.parseInt(rangeRaw, 10);
        end = stepRaw !== undefined ? max : start;
      } else {
        return { ok: false, error: `Unsupported token "${rangeRaw}"` };
      }
    }
    if (wrapSunday && start === 7) start = 0;
    if (wrapSunday && end === 7) end = 7;
    if (start < min || end > (wrapSunday ? 7 : max) || start > end) {
      return { ok: false, error: `Out of bounds (${min}-${max}): "${trimmed}"` };
    }
    for (let v = start; v <= end; v += step) {
      values.add(wrapSunday && v === 7 ? 0 : v);
    }
  }
  return { ok: true, values };
}

function describeCron(minStr, hrStr, domStr, monStr, dowStr) {
  const pad2 = (n) => String(n).padStart(2, "0");
  if (minStr === "*" && hrStr === "*" && domStr === "*" && monStr === "*" && dowStr === "*") {
    return "Every minute (UTC)";
  }
  if (minStr.startsWith("*/") && hrStr === "*" && domStr === "*" && monStr === "*" && dowStr === "*") {
    return `Every ${minStr.slice(2)} minutes (UTC)`;
  }
  if (/^\d+$/.test(minStr) && hrStr === "*" && domStr === "*" && monStr === "*" && dowStr === "*") {
    return `Every hour at minute :${pad2(minStr)} (UTC)`;
  }
  if (/^\d+$/.test(minStr) && hrStr.startsWith("*/") && domStr === "*" && monStr === "*" && dowStr === "*") {
    return `Every ${hrStr.slice(2)} hours at minute :${pad2(minStr)} (UTC)`;
  }
  const timePart = /^\d+$/.test(minStr) && /^\d+$/.test(hrStr)
    ? `at ${pad2(hrStr)}:${pad2(minStr)} UTC`
    : `at minute ${minStr}, hour ${hrStr} UTC`;

  if (domStr === "*" && monStr === "*" && dowStr === "*") return `Daily ${timePart}`;
  if (domStr === "*" && monStr === "*" && /^\d$/.test(dowStr)) {
    const dow = Number.parseInt(dowStr, 10) % 7;
    return `Every ${DOW_NAMES[dow]} ${timePart}`;
  }
  if (domStr === "*" && monStr === "*" && dowStr === "1-5") return `Weekdays (Mon–Fri) ${timePart}`;
  if (/^\d+$/.test(domStr) && monStr === "*" && dowStr === "*") return `Monthly on day ${domStr} ${timePart}`;
  if (/^\d+$/.test(domStr) && /^\d+$/.test(monStr) && dowStr === "*") {
    const mName = MONTH_NAMES[Number.parseInt(monStr, 10)] || `month ${monStr}`;
    return `Yearly on ${mName} ${domStr} ${timePart}`;
  }
  return `Runs ${timePart} (day=${domStr}, month=${monStr}, dow=${dowStr})`;
}

/**
 * Validate and explain a Netlify Scheduled Function UTC cron expression, and compute
 * the next N UTC execution timestamps deterministically with zero dependencies.
 */
export function explainCronSchedule(expr, { now = new Date(), count = 5 } = {}) {
  const raw = String(expr || "").trim();
  if (!raw) {
    return { ok: false, error: "Enter a 5-field UTC cron expression (e.g. '0 */6 * * *') or shorthand (@hourly, @daily)." };
  }

  const lower = raw.toLowerCase();
  const normalized = CRON_ALIASES[lower] || raw;
  const fields = normalized.split(/\s+/);
  if (fields.length === 6) {
    return {
      ok: false,
      expression: raw,
      error: "Detected 6 fields (seconds). Netlify Scheduled Functions only support standard 5-field cron (minimum interval: 1 minute, UTC only).",
    };
  }
  if (fields.length !== 5) {
    return {
      ok: false,
      expression: raw,
      error: `Expected 5 space-separated fields (minute hour day-of-month month day-of-week), got ${fields.length}.`,
    };
  }

  const [minStr, hrStr, domStr, monStr, dowStr] = fields;
  const mins = parseCronField(minStr, 0, 59);
  const hrs = parseCronField(hrStr, 0, 23);
  const doms = parseCronField(domStr, 1, 31);
  const mons = parseCronField(monStr, 1, 12);
  const dows = parseCronField(dowStr, 0, 6, { wrapSunday: true });

  for (const [label, res] of [["minute", mins], ["hour", hrs], ["day-of-month", doms], ["month", mons], ["day-of-week", dows]]) {
    if (!res.ok) return { ok: false, expression: raw, error: `Invalid ${label} field: ${res.error}` };
  }

  const nextRuns = [];
  const startMs = Math.floor(new Date(now).getTime() / 60_000) * 60_000 + 60_000;
  const cursor = new Date(startMs);
  const domWild = domStr === "*";
  const dowWild = dowStr === "*";
  // Cap scan at 366 days of minutes (~527,040 iterations max, fast-jumping unmatched months/days/hours)
  const limitDate = new Date(startMs + 366 * 24 * 60 * 60 * 1000);
  let steps = 0;

  while (nextRuns.length < Math.min(10, Math.max(1, count)) && cursor < limitDate && steps < 100_000) {
    steps += 1;
    const m = cursor.getUTCMonth() + 1;
    if (!mons.values.has(m)) {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const dom = cursor.getUTCDate();
    const dow = cursor.getUTCDay();
    const dayMatches =
      domWild && dowWild
        ? true
        : domWild
          ? dows.values.has(dow)
          : dowWild
            ? doms.values.has(dom)
            : doms.values.has(dom) || dows.values.has(dow);
    if (!dayMatches) {
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      cursor.setUTCHours(0, 0, 0, 0);
      continue;
    }
    const h = cursor.getUTCHours();
    if (!hrs.values.has(h)) {
      cursor.setUTCHours(h + 1, 0, 0, 0);
      continue;
    }
    const min = cursor.getUTCMinutes();
    if (!mins.values.has(min)) {
      cursor.setUTCMinutes(min + 1, 0, 0);
      continue;
    }
    nextRuns.push(cursor.toISOString());
    cursor.setUTCMinutes(min + 1, 0, 0);
  }

  const warnings = [];
  if (minStr === "*" && hrStr === "*") {
    warnings.push("Runs every minute (1,440 invocations/day). Confirm credit/invocation budgets and keep execution under Netlify's 30-second Scheduled Function limit.");
  }

  return {
    ok: true,
    expression: raw,
    normalized,
    timezone: "UTC",
    description: describeCron(minStr, hrStr, domStr, monStr, dowStr),
    nextRuns,
    warnings,
    notes: [
      "Netlify Scheduled Functions execute strictly in UTC, run only on published production deploys (not Deploy Previews), and have a 30-second execution limit.",
    ],
  };
}

/* =========================================================
   Netlify Custom Domain DNS Blueprint Generator (Client + Server)
   ========================================================= */
export function generateDnsBlueprint({ domain = "example.com", siteSlug = "my-site", useNetlifyDns = false } = {}) {
  const cleanDomain = String(domain || "example.com")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/\.$/, "") || "example.com";
  const isWww = cleanDomain.startsWith("www.");
  const apex = isWww ? cleanDomain.slice(4) : cleanDomain;
  const cleanSlug = String(siteSlug || "my-site").trim().toLowerCase().replace(/\.netlify\.app$/i, "") || "my-site";
  const netlifyTarget = `${cleanSlug}.netlify.app`;

  const records = useNetlifyDns
    ? [
        { type: "NS", host: apex, value: "dns1.p01.nsone.net (copy exact 4 nameservers from Netlify Domain UI)" },
        { type: "NS", host: apex, value: "dns2.p01.nsone.net" },
        { type: "NETLIFY", host: apex, value: `${netlifyTarget} (auto-managed by Netlify DNS)` },
        { type: "NETLIFY", host: `www.${apex}`, value: `${netlifyTarget} (auto-managed by Netlify DNS)` },
      ]
    : [
        { type: "A", host: "@ (apex)", value: "75.2.60.5 (Netlify Global Load Balancer)" },
        { type: "CNAME", host: "www", value: netlifyTarget },
        { type: "CAA", host: "@ (optional)", value: '0 issue "letsencrypt.org" (required only if you already set CAA records)' },
      ];

  const digCommands = [
    `dig +short A ${apex}`,
    `dig +short CNAME www.${apex}`,
    `dig +short CAA ${apex}`,
    `dig +short NS ${apex}`,
  ];

  return {
    domain: apex,
    wwwDomain: `www.${apex}`,
    netlifyTarget,
    mode: useNetlifyDns ? "netlify-dns" : "external-dns",
    records,
    digCommands,
  };
}
