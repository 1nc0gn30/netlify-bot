/**
 * Read-only, SSRF-safe Netlify Custom Domain DNS & Let's Encrypt CAA Inspector.
 *
 * Queries public DNS records (A, AAAA, CNAME, NS, CAA) for a validated public hostname
 * and reports whether apex/subdomain routing points cleanly to Netlify Edge / Netlify DNS
 * and whether CAA records permit Netlify's automatic Let's Encrypt SSL certificates.
 */
import dns from "node:dns/promises";
import { generateDnsBlueprint } from "../../../public/tools-engine.js";

const BLOCKED_SUFFIXES = [".local", ".localhost", ".internal", ".home.arpa", ".lan", ".localdomain"];
const NETLIFY_APEX_IPS = new Set(["75.2.60.5", "99.83.190.102"]);

export function validatePublicDomain(raw) {
  const cleaned = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "")
    .replace(/:\d+$/, "")
    .replace(/\.$/, "");

  if (!cleaned || cleaned.length > 253) {
    throw new Error("Enter a valid public domain name (e.g. example.com or www.example.com).");
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(cleaned) || cleaned.includes(":")) {
    throw new Error("Enter a domain name, not an IP address.");
  }
  if (cleaned === "localhost" || BLOCKED_SUFFIXES.some((s) => cleaned.endsWith(s))) {
    throw new Error("Local and internal hostnames are blocked.");
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(cleaned)) {
    throw new Error("Malformed domain name. Use letters, digits, hyphens, and dots only.");
  }
  return cleaned;
}

async function safeLookup(fn, host, timeoutMs = 4500) {
  try {
    return await Promise.race([
      fn(host),
      new Promise((_, reject) => setTimeout(() => reject(new Error("DNS timeout")), timeoutMs)),
    ]);
  } catch {
    return [];
  }
}

export async function inspectNetlifyDns(rawDomain, { dnsImpl = dns, siteSlug = "" } = {}) {
  const domain = validatePublicDomain(rawDomain);
  const isWww = domain.startsWith("www.");
  const apex = isWww ? domain.slice(4) : domain;
  const wwwHost = `www.${apex}`;

  const [aRecords, aaaaRecords, cnameRecords, wwwCname, nsRecords, caaRecords] = await Promise.all([
    safeLookup((h) => dnsImpl.resolve4(h), domain),
    safeLookup((h) => dnsImpl.resolve6(h), domain),
    safeLookup((h) => dnsImpl.resolveCname(h), domain),
    domain === wwwHost ? Promise.resolve([]) : safeLookup((h) => dnsImpl.resolveCname(h), wwwHost),
    safeLookup((h) => dnsImpl.resolveNs(h), apex),
    safeLookup((h) => dnsImpl.resolveCaa(h), apex),
  ]);

  const pointsToNetlifyApexIp = aRecords.some((ip) => NETLIFY_APEX_IPS.has(ip));
  const pointsToNetlifyCname = [...cnameRecords, ...wwwCname].some((c) =>
    /(?:\.netlify\.app|\.?netlify\.com)\.?$/i.test(String(c)),
  );
  const usesNetlifyDns = nsRecords.some((ns) => /\.nsone\.net\.?$/i.test(String(ns)));
  const isNetlifyDomain = domain.endsWith(".netlify.app") || pointsToNetlifyApexIp || pointsToNetlifyCname || usesNetlifyDns;

  const caaIssues = (caaRecords || [])
    .filter((r) => r && (r.issue || r.issuewild))
    .map((r) => String(r.issue || r.issuewild || "").toLowerCase());
  const allowsLetsEncrypt = caaIssues.length === 0 || caaIssues.some((v) => v.includes("letsencrypt.org"));

  const checks = [];
  checks.push({
    id: "routing",
    ok: isNetlifyDomain,
    level: isNetlifyDomain ? "pass" : "warn",
    msg: domain.endsWith(".netlify.app")
      ? `${domain} is a native Netlify subdomain.`
      : pointsToNetlifyApexIp
        ? `A record resolves to Netlify Load Balancer (${aRecords.join(", ")}).`
        : pointsToNetlifyCname
          ? `CNAME points to Netlify (${[...cnameRecords, ...wwwCname].join(", ")}).`
          : usesNetlifyDns
            ? `Authoritative nameservers use Netlify DNS (${nsRecords.slice(0, 2).join(", ")}).`
            : `No Netlify Load Balancer A record (75.2.60.5), *.netlify.app CNAME, or Netlify NS detected yet (A=${aRecords.join(", ") || "none"}).`,
  });

  if (aRecords.length > 1 && pointsToNetlifyApexIp && aRecords.some((ip) => !NETLIFY_APEX_IPS.has(ip))) {
    checks.push({
      id: "conflicting-a",
      ok: false,
      level: "error",
      msg: `Conflicting apex A records detected (${aRecords.join(", ")}). Remove non-Netlify A records so traffic does not split or fail Let's Encrypt HTTP-01 validation.`,
    });
  }

  checks.push({
    id: "ssl-caa",
    ok: allowsLetsEncrypt,
    level: allowsLetsEncrypt ? "pass" : "error",
    msg: caaIssues.length === 0
      ? "No restrictive CAA records blocking Netlify's automatic Let's Encrypt SSL provisioning."
      : allowsLetsEncrypt
        ? `CAA records permit letsencrypt.org (${caaIssues.join(", ")}).`
        : `CAA records (${caaIssues.join(", ")}) do NOT authorize letsencrypt.org — Netlify TLS certificate provisioning will fail until you add: 0 issue "letsencrypt.org".`,
  });

  if (wwwCname.length && !domain.endsWith(".netlify.app")) {
    checks.push({
      id: "www-cname",
      ok: wwwCname.some((c) => /netlify\.(?:app|com)/i.test(c)),
      level: wwwCname.some((c) => /netlify\.(?:app|com)/i.test(c)) ? "pass" : "info",
      msg: `www.${apex} CNAME -> ${wwwCname.join(", ")}.`,
    });
  }

  const blueprint = generateDnsBlueprint({
    domain: apex,
    siteSlug: siteSlug || (domain.endsWith(".netlify.app") ? domain.replace(/\.netlify\.app$/, "") : "your-site"),
    useNetlifyDns: usesNetlifyDns,
  });

  return {
    ok: checks.every((c) => c.level !== "error"),
    domain,
    apex,
    isNetlifyDomain,
    usesNetlifyDns,
    allowsLetsEncrypt,
    records: {
      a: aRecords,
      aaaa: aaaaRecords,
      cname: cnameRecords,
      wwwCname,
      ns: nsRecords,
      caa: caaRecords,
    },
    checks,
    blueprint,
  };
}
