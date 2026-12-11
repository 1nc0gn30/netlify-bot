import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { cacheDir, communityGuidePath, knowledgeDir } from "./paths.js";
import { LIMITS } from "./guards.js";

export const SOURCE_CATALOG = [
  { id: "netlify-ai", url: "https://netlify.ai", title: "Netlify setup for AI agents" },
  { id: "llms", url: "https://docs.netlify.com/llms.txt", title: "Netlify docs index for LLMs" },
  { id: "ai-gateway", url: "https://docs.netlify.com/build/ai-gateway/overview.md", title: "Netlify AI Gateway overview" },
  { id: "agent-runners", url: "https://docs.netlify.com/build/build-with-ai/agent-runners/overview.md", title: "Agent Runners & Connectors" },
  { id: "agent-setup", url: "https://docs.netlify.com/build/build-with-ai/agent-setup-guides/agent-setup-overview.md", title: "Agent Setup, Skills & MCP Server" },
  { id: "server", url: "https://docs.netlify.com/build/server.md", title: "Netlify Server overview" },
  { id: "server-get-started", url: "https://docs.netlify.com/build/server/get-started.md", title: "Get started with Netlify Server" },
  { id: "server-local", url: "https://docs.netlify.com/build/server/local-development.md", title: "Netlify Server local development" },
  { id: "functions", url: "https://docs.netlify.com/build/functions/overview.md", title: "Netlify Functions overview" },
  { id: "functions-get-started", url: "https://docs.netlify.com/build/functions/get-started.md", title: "Get started with Functions" },
  { id: "edge", url: "https://docs.netlify.com/build/edge-functions/overview.md", title: "Edge Functions overview" },
  { id: "async-workloads", url: "https://docs.netlify.com/build/async-workloads/overview.md", title: "Async Workloads overview" },
  { id: "database", url: "https://docs.netlify.com/build/data-and-storage/netlify-database/index.md", title: "Netlify Database (Postgres)" },
  { id: "database-start", url: "https://docs.netlify.com/build/data-and-storage/netlify-database/getting-started.md", title: "Netlify Database getting started" },
  { id: "blobs", url: "https://docs.netlify.com/build/data-and-storage/netlify-blobs.md", title: "Netlify Blobs" },
  { id: "image-cdn", url: "https://docs.netlify.com/build/image-cdn/overview.md", title: "Netlify Image CDN" },
  { id: "caching", url: "https://docs.netlify.com/build/caching/caching-overview.md", title: "Caching & Cache-Control overview" },
  { id: "cache-api", url: "https://docs.netlify.com/build/caching/cache-api.md", title: "Netlify Cache API" },
  { id: "forms", url: "https://docs.netlify.com/manage/forms/setup.md", title: "Netlify Forms setup" },
  { id: "redirects", url: "https://docs.netlify.com/manage/routing/redirects/overview.md", title: "Redirects & Rewrites" },
  { id: "file-config", url: "https://docs.netlify.com/build/configure-builds/file-based-configuration.md", title: "File-based configuration (netlify.toml)" },
  { id: "env-vars", url: "https://docs.netlify.com/build/environment-variables/overview.md", title: "Environment Variables overview" },
  { id: "secrets-controller", url: "https://docs.netlify.com/build/environment-variables/secrets-controller.md", title: "Secrets Controller & Scanning" },
  { id: "build-plugins", url: "https://docs.netlify.com/extend/develop-and-share/develop-build-plugins.md", title: "Netlify Build Plugins" },
  { id: "domains", url: "https://docs.netlify.com/manage/domains/domains-fundamentals/understand-domains.md", title: "Custom Domains & DNS" },
  { id: "https-ssl", url: "https://docs.netlify.com/manage/domains/secure-domains-with-https/https-ssl.md", title: "HTTPS & SSL Certificates" },
  { id: "dns-troubleshooting", url: "https://docs.netlify.com/manage/domains/troubleshooting-tips.md", title: "DNS & HTTPS Troubleshooting" },
  { id: "cli", url: "https://docs.netlify.com/api-and-cli-guides/cli-guides/get-started-with-cli.md", title: "Get started with the CLI" },
  { id: "preview-servers", url: "https://docs.netlify.com/manage/preview-servers/overview.md", title: "Preview Servers" },
  { id: "dev-cli", url: "https://github.com/netlify/cli/blob/main/docs/commands/dev.md", title: "netlify dev command (CLI docs)" },
];

const UA = "Cove-Community-Netlify-Guide/0.1 (fan-made community helper; not affiliated with Netlify)";
const MAX_SOURCE_CHARS = 40_000;
let lastRefresh = null;
let refreshing = null;

async function fetchText(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LIMITS.fetchTimeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: {
        "user-agent": UA,
        accept: "text/plain, text/markdown, text/html;q=0.8, */*;q=0.1",
      },
    });
    if (!res.ok) {
      return { ok: false, status: res.status, text: "" };
    }
    const text = (await res.text()).slice(0, MAX_SOURCE_CHARS);
    return { ok: true, status: res.status, text };
  } catch (err) {
    return { ok: false, status: 0, text: "", error: err.message };
  } finally {
    clearTimeout(timer);
  }
}

function htmlToText(input, url) {
  const looksHtml = /<html/i.test(input) || /<body/i.test(input);
  if (!looksHtml) return input;
  return input
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export async function refreshOfficialSources({ reason = "manual" } = {}) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    await mkdir(cacheDir, { recursive: true });
    const results = [];
    for (const source of SOURCE_CATALOG) {
      const fetched = await fetchText(source.url);
      const body = fetched.ok ? htmlToText(fetched.text, source.url) : "";
      const record = {
        ...source,
        ok: fetched.ok && body.length > 40,
        status: fetched.status,
        error: fetched.error || (fetched.ok ? null : `HTTP ${fetched.status}`),
        fetchedAt: new Date().toISOString(),
        chars: body.length,
        reason,
      };
      if (record.ok) {
        await writeFile(join(cacheDir, `${source.id}.md`), `# ${source.title}\n\nSource: ${source.url}\nFetched: ${record.fetchedAt}\n\n${body}\n`);
      }
      results.push(record);
    }
    lastRefresh = {
      at: new Date().toISOString(),
      reason,
      sources: results,
      okCount: results.filter((r) => r.ok).length,
    };
    await writeFile(join(cacheDir, "index.json"), `${JSON.stringify(lastRefresh, null, 2)}\n`);
    return lastRefresh;
  })();
  try {
    return await refreshing;
  } finally {
    refreshing = null;
  }
}

export async function loadCachedSources() {
  if (!existsSync(join(cacheDir, "index.json"))) return { at: null, sources: [], okCount: 0 };
  try {
    const raw = JSON.parse(await readFile(join(cacheDir, "index.json"), "utf8"));
    lastRefresh = raw;
    return raw;
  } catch {
    return { at: null, sources: [], okCount: 0 };
  }
}

export async function ensureFresh({ reason = "startup", maxAgeMs = 6 * 60 * 60 * 1000 } = {}) {
  const current = lastRefresh || (await loadCachedSources());
  if (current?.at && Date.now() - Date.parse(current.at) < maxAgeMs) {
    return current;
  }
  return refreshOfficialSources({ reason });
}

export async function readCommunityGuide() {
  try {
    return await readFile(communityGuidePath, "utf8");
  } catch {
    return "";
  }
}

export async function writeCommunityGuide(markdown) {
  await mkdir(knowledgeDir, { recursive: true });
  await writeFile(communityGuidePath, markdown.endsWith("\n") ? markdown : `${markdown}\n`);
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "what", "when", "where",
  "how", "do", "does", "did", "into", "your", "about", "have", "will", "should", "would",
  "could", "can", "are", "was", "were", "not", "but", "use", "using", "netlify",
  "is", "it", "to", "in", "on", "of", "be", "or", "as", "at", "by", "an", "my", "we",
]);

function tokenizeQuery(query) {
  return [...new Set(
    String(query || "")
      .toLowerCase()
      .replace(/[^a-z0-9._:/-]+/g, " ")
      .split(/\s+/)
      .filter((tok) => tok.length >= 2 && !STOPWORDS.has(tok)),
  )];
}

function scoreSource(source, text, terms) {
  if (!terms.length) return 0;
  const idLower = String(source.id || "").toLowerCase();
  const idTokens = new Set(idLower.split(/[^a-z0-9]+/).filter(Boolean));
  const titleLower = String(source.title || "").toLowerCase();
  const titleTokens = new Set(titleLower.split(/[^a-z0-9]+/).filter(Boolean));
  const bodyLower = String(text || "").toLowerCase();
  let score = 0;
  for (const term of terms) {
    if (idLower === term) score += 30;
    else if (idTokens.has(term)) score += 18;
    else if (idLower.includes(term)) score += 6;
    if (titleTokens.has(term)) score += 14;
    else if (titleLower.includes(term)) score += 4;
    let idx = 0;
    let hits = 0;
    while (hits < 8) {
      const next = bodyLower.indexOf(term, idx);
      if (next === -1) break;
      hits += 1;
      idx = next + term.length;
    }
    score += hits * 2;
  }
  return score;
}

function cleanDocBody(raw) {
  let text = String(raw || "").replace(/\r\n/g, "\n");
  // Strip cache header lines (# Title / Source: / Fetched:)
  text = text.replace(/^# [^\n]+\n+Source: [^\n]+\nFetched: [^\n]+\n+/m, "");
  // Strip YAML frontmatter blocks
  text = text.replace(/^---\n[\s\S]*?\n---\n*/m, "");
  // Strip repeated docs.netlify.com llms.txt callout banner
  text = text.replace(/^>\s*For the complete documentation index for AI agents,[\s\S]*?(?:\n\n|$)/gm, "");
  // Convert markdown links [label](url) -> label for clean readable snippets
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  return text.trim();
}

function extractSnippet(text, terms, maxLen = 220) {
  const clean = cleanDocBody(text);
  if (!clean) return "";
  const lower = clean.toLowerCase();
  let bestIdx = -1;
  for (const term of terms) {
    const idx = lower.indexOf(term);
    if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) bestIdx = idx;
  }
  if (bestIdx === -1) {
    const firstPara = clean
      .split(/\n{2,}/)
      .map((p) => p.replace(/^#+\s*/, "").replace(/\s+/g, " ").trim())
      .find((p) => p.length > 35 && !p.startsWith("|") && !p.startsWith("```")) || clean;
    return firstPara.replace(/\s+/g, " ").trim().slice(0, maxLen);
  }
  const start = Math.max(0, bestIdx - 60);
  const slice = clean.slice(start, start + maxLen).replace(/[#*`]+/g, "").replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${slice}${start + maxLen < clean.length ? "…" : ""}`;
}

export function parseVerifiedClaims(markdown) {
  const text = String(markdown || "");
  const claims = [];
  const sectionMatch = text.match(/## Verified claims\s*\n([\s\S]*?)(?:\n## |$)/);
  if (!sectionMatch) return claims;
  const blocks = sectionMatch[1].split(/\n###\s+/).filter((b) => b.trim());
  for (const block of blocks) {
    const lines = block.trim().split(/\r?\n/);
    const id = (lines[0] || "").trim();
    if (!id) continue;
    const testLine = lines.find((l) => l.startsWith("- Test:")) || "";
    const resultLine = lines.find((l) => l.startsWith("- Result:")) || "";
    const excerptLine = lines.find((l) => l.startsWith("- Excerpt:")) || "";
    const claimLines = lines
      .slice(1)
      .filter((l) => l.trim() && !l.startsWith("- Test:") && !l.startsWith("- Result:") && !l.startsWith("- Excerpt:"));
    claims.push({
      id,
      claim: claimLines.join(" ").trim(),
      command: testLine.replace(/^- Test:\s*`?| `?$/g, "").replace(/`/g, "").trim(),
      result: resultLine.replace(/^- Result:\s*/i, "").trim() || "pass",
      excerpt: excerptLine.replace(/^- Excerpt:\s*/i, "").replace(/^`|`$/g, "").trim(),
    });
  }
  return claims;
}

export async function searchKnowledge({ query = "", limit = 12 } = {}) {
  const terms = tokenizeQuery(query);
  const community = await readCommunityGuide();
  const claims = parseVerifiedClaims(community);
  const index = lastRefresh || (await loadCachedSources());
  const matches = [];

  for (const claim of claims) {
    const hay = `${claim.id} ${claim.command} ${claim.claim} ${claim.excerpt}`.toLowerCase();
    let score = terms.length ? 0 : 10;
    for (const term of terms) {
      if (claim.id.toLowerCase().includes(term)) score += 10;
      if (claim.command.toLowerCase().includes(term)) score += 8;
      if (hay.includes(term)) score += 4;
    }
    if (!terms.length || score > 0) {
      matches.push({
        kind: "verified-claim",
        id: claim.id,
        title: claim.command || claim.id,
        url: "/netlify-ai.md",
        snippet: claim.claim,
        command: claim.command,
        excerpt: claim.excerpt,
        score: score + 5,
      });
    }
  }

  let officialCount = 0;
  for (const source of SOURCE_CATALOG) {
    const file = join(cacheDir, `${source.id}.md`);
    if (!existsSync(file)) continue;
    try {
      const text = (await readFile(file, "utf8")).trim();
      if (!text) continue;
      officialCount += 1;
      const score = terms.length ? scoreSource(source, text, terms) : 5;
      if (!terms.length || score > 0) {
        matches.push({
          kind: "official-source",
          id: source.id,
          title: source.title,
          url: source.url,
          snippet: extractSnippet(text, terms),
          chars: text.length,
          score,
        });
      }
    } catch {
      /* skip unreadable cache file */
    }
  }
  if (officialCount === 0) {
    for (const source of SOURCE_CATALOG) {
      const metaText = `${source.title} ${source.url}`;
      const score = terms.length ? scoreSource(source, metaText, terms) : 5;
      if (!terms.length || score > 0) {
        matches.push({
          kind: "official-source",
          id: source.id,
          title: source.title,
          url: source.url,
          snippet: source.title,
          chars: metaText.length,
          score,
        });
      }
    }
  }

  matches.sort((a, b) => b.score - a.score);
  return {
    query: String(query || "").trim(),
    refreshedAt: index.at || null,
    okCount: index.okCount || 0,
    totalClaims: claims.length,
    totalSources: SOURCE_CATALOG.length,
    claims,
    sources: (index.sources || SOURCE_CATALOG).map((s) => ({
      id: s.id,
      title: s.title,
      url: s.url,
      ok: s.ok ?? existsSync(join(cacheDir, `${s.id}.md`)),
      status: s.status ?? null,
      chars: s.chars ?? null,
    })),
    matches: matches.slice(0, Math.max(1, Math.min(30, Number(limit) || 12))),
  };
}

export async function buildPromptKnowledge({ maxChars = 48_000, query = "" } = {}) {
  const chunks = [];
  const community = await readCommunityGuide();
  if (community.trim()) {
    chunks.push(`# Community-maintained guide (verified claims only)\n\n${community.trim()}`);
  }
  const index = lastRefresh || (await loadCachedSources());
  const terms = tokenizeQuery(query);
  const loaded = [];
  for (let i = 0; i < SOURCE_CATALOG.length; i += 1) {
    const source = SOURCE_CATALOG[i];
    const file = join(cacheDir, `${source.id}.md`);
    if (!existsSync(file)) continue;
    try {
      const text = (await readFile(file, "utf8")).trim();
      if (!text) continue;
      // Pin netlify-ai near the top; rank remaining docs by query relevance when a question is present.
      const boost = source.id === "netlify-ai" ? 1000 : 0;
      const score = boost + scoreSource(source, text, terms);
      loaded.push({ source, text, score, order: i });
    } catch {
      // skip unreadable cache files
    }
  }
  if (loaded.length === 0) {
    // Cold-cache fallback (fresh checkout / serverless cold start): rank SOURCE_CATALOG metadata deterministically.
    for (let i = 0; i < SOURCE_CATALOG.length; i += 1) {
      const source = SOURCE_CATALOG[i];
      const boost = source.id === "netlify-ai" ? 1000 : 0;
      const score = boost + scoreSource(source, `${source.title} ${source.url}`, terms);
      loaded.push({ source, text: "", score, order: i });
    }
  }
  if (terms.length) {
    loaded.sort((a, b) => (b.score - a.score) || (a.order - b.order));
  }
  const rankedIds = [];
  for (const item of loaded) {
    if (item.text) chunks.push(item.text);
    rankedIds.push(item.source.id);
  }
  let combined = chunks.join("\n\n---\n\n");
  if (combined.length > maxChars) {
    combined = `${combined.slice(0, maxChars)}\n\n[Knowledge truncated for length. Prefer the community guide and netlify.ai when unsure.]`;
  }
  return {
    text: combined,
    refreshedAt: index.at || null,
    sourceCount: index.okCount || 0,
    rankedSources: rankedIds.slice(0, 6),
  };
}

export function knowledgeStatus() {
  return lastRefresh;
}

export { knowledgeDir, communityGuidePath };
