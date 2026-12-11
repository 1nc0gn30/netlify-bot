/**
 * SSRF-hardened live HTTPS URL header & Netlify Edge probe.
 *
 * Strictly permits public https:// URLs on standard port 443, blocks all
 * loopback, RFC1918, link-local, CGNAT, and IPv6 ULA/loopback addresses both
 * syntactically and after DNS resolution.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { inspectHeaders } from "./netlify-tools.js";

const BLOCKED_HOSTNAMES = new Set(["localhost", "localhost.localdomain", "ip6-localhost", "ip6-loopback"]);

export function isPrivateIp(ipRaw) {
  const ip = String(ipRaw || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!ip) return true;
  if (ip === "::1" || ip === "::" || ip === "0.0.0.0") return true;

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
  const v4Mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  const v4 = v4Mapped ? v4Mapped[1] : isIP(ip) === 4 ? ip : null;
  if (v4) {
    const parts = v4.split(".").map((n) => Number.parseInt(n, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
    if (a === 169 && b === 254) return true; // link-local / cloud metadata 169.254.169.254
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  // IPv6 private / link-local / ULA ranges
  if (isIP(ip) === 6) {
    if (ip.startsWith("fc") || ip.startsWith("fd") || ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb") || ip.startsWith("ff")) {
      return true;
    }
    return false;
  }
  return true;
}

export async function validatePublicHttpsUrl(rawUrl, { lookupImpl = lookup } = {}) {
  const input = String(rawUrl || "").trim();
  if (!input) {
    const err = new Error("Provide a public https:// URL to probe.");
    err.status = 400;
    throw err;
  }
  let parsed;
  try {
    parsed = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    const err = new Error("Invalid URL format.");
    err.status = 400;
    throw err;
  }
  if (parsed.protocol !== "https:") {
    const err = new Error("Only public https:// URLs can be probed.");
    err.status = 400;
    throw err;
  }
  if (parsed.username || parsed.password) {
    const err = new Error("Credentials in URL are not allowed.");
    err.status = 400;
    throw err;
  }
  if (parsed.port && parsed.port !== "443") {
    const err = new Error("Only standard HTTPS port 443 is permitted.");
    err.status = 400;
    throw err;
  }
  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".localhost") ||
    !host.includes(".")
  ) {
    const err = new Error("Local, internal, and non-public hostnames are blocked.");
    err.status = 403;
    throw err;
  }
  if (isIP(host)) {
    if (isPrivateIp(host)) {
      const err = new Error("Private or loopback IP addresses are blocked.");
      err.status = 403;
      throw err;
    }
    return parsed;
  }

  let resolved;
  try {
    resolved = await lookupImpl(host, { all: true });
  } catch {
    const err = new Error(`Could not resolve DNS for ${host}.`);
    err.status = 502;
    throw err;
  }
  if (!Array.isArray(resolved) || !resolved.length) {
    const err = new Error(`No DNS records returned for ${host}.`);
    err.status = 502;
    throw err;
  }
  for (const rec of resolved) {
    if (isPrivateIp(rec.address)) {
      const err = new Error(`Resolved address for ${host} is non-public and blocked.`);
      err.status = 403;
      throw err;
    }
  }
  return parsed;
}

const SAFE_EXPOSED_HEADERS = new Set([
  "server",
  "content-type",
  "cache-control",
  "cache-status",
  "netlify-cdn-cache-control",
  "netlify-vary",
  "vary",
  "etag",
  "age",
  "location",
  "strict-transport-security",
  "x-frame-options",
  "x-content-type-options",
  "referrer-policy",
  "permissions-policy",
  "content-security-policy",
  "cross-origin-opener-policy",
  "cross-origin-resource-policy",
  "x-nf-request-id",
  "x-robots-tag",
]);

async function probeSiblingPath(origin, pathname, { fetchImpl, signal }) {
  try {
    const res = await fetchImpl(`${origin}${pathname}`, {
      method: "HEAD",
      redirect: "manual",
      signal,
      headers: { "user-agent": "Cove-Netlify-Inspector/0.2 (read-only discovery check)" },
    });
    return { path: pathname, ok: res.status >= 200 && res.status < 300, status: res.status };
  } catch {
    return { path: pathname, ok: false, status: 0 };
  }
}

export async function probeLiveUrl(rawUrl, { timeoutMs = 6000, fetchImpl = fetch, lookupImpl = lookup, checkDiscovery = false } = {}) {
  const parsed = await validatePublicHttpsUrl(rawUrl, { lookupImpl });
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  const start = Date.now();
  try {
    let res = await fetchImpl(parsed.toString(), {
      method: "HEAD",
      redirect: "manual",
      signal: abort.signal,
      headers: { "user-agent": "Cove-Netlify-Inspector/0.2 (read-only header check)" },
    });
    if (res.status === 405 || res.status === 501) {
      res = await fetchImpl(parsed.toString(), {
        method: "GET",
        redirect: "manual",
        signal: abort.signal,
        headers: { "user-agent": "Cove-Netlify-Inspector/0.2 (read-only header check)" },
      });
    }
    const latencyMs = Date.now() - start;
    const exposed = {};
    for (const [k, v] of res.headers.entries()) {
      const lower = k.toLowerCase();
      if (SAFE_EXPOSED_HEADERS.has(lower)) {
        exposed[k] = String(v).slice(0, 600);
      }
    }

    const reqPath = parsed.pathname || "/";
    const syntheticRules = `${reqPath}\n${Object.entries(exposed).map(([k, v]) => `  ${k}: ${v}`).join("\n")}\n`;
    const audit = inspectHeaders(syntheticRules, reqPath);

    const serverHdr = res.headers.get("server") || "";
    const nfReqId = res.headers.get("x-nf-request-id") || null;
    const cacheStatus = res.headers.get("cache-status") || null;
    const isNetlify = /netlify/i.test(serverHdr) || Boolean(nfReqId) || /netlify/i.test(cacheStatus || "");

    let discovery = null;
    if (checkDiscovery) {
      const [robots, sitemap, llms] = await Promise.all([
        probeSiblingPath(parsed.origin, "/robots.txt", { fetchImpl, signal: abort.signal }),
        probeSiblingPath(parsed.origin, "/sitemap.xml", { fetchImpl, signal: abort.signal }),
        probeSiblingPath(parsed.origin, "/llms.txt", { fetchImpl, signal: abort.signal }),
      ]);
      discovery = { robotsTxt: robots, sitemapXml: sitemap, llmsTxt: llms };
    }

    return {
      ok: true,
      url: parsed.toString(),
      status: res.status,
      latencyMs,
      redirectedTo: res.headers.get("location") || null,
      isNetlify,
      netlifyEdge: {
        server: serverHdr || null,
        requestId: nfReqId,
        cacheStatus,
      },
      effectiveHeaders: exposed,
      score: audit.score,
      grade: audit.grade,
      checks: audit.checks,
      warnings: audit.warnings,
      ...(discovery ? { discovery } : {}),
    };
  } catch (err) {
    if (err.status) throw err;
    const e = new Error(err?.name === "AbortError" ? `Timed out probing ${parsed.hostname}.` : `Failed to probe ${parsed.hostname}: ${err.message}`);
    e.status = 502;
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
