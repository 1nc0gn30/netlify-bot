/**
 * Opt-in Netlify AI Gateway provider & Netlify platform runtime telemetry.
 *
 * When a site is deployed on a Netlify credit-based plan (with at least one
 * production deploy), Netlify automatically injects provider credentials and
 * gateway base URLs into Functions, Edge Functions, and Server runtimes:
 *   - OPENAI_API_KEY + OPENAI_BASE_URL
 *   - OPENROUTER_API_KEY + OPENROUTER_BASE_URL
 *   - ANTHROPIC_API_KEY + ANTHROPIC_BASE_URL
 *   - GEMINI_API_KEY + GOOGLE_GEMINI_BASE_URL
 *   - NETLIFY_AI_GATEWAY_KEY + NETLIFY_AI_GATEWAY_URL
 *
 * To protect public hosts from unexpected credit usage, Cove keeps this
 * provider OFF by default unless COVE_ENABLE_AI_GATEWAY=1 is explicitly set.
 */
import { ProviderError } from "./provider-error.js";
import { LIMITS } from "./guards.js";
import { iterateSse } from "./cloud-providers.js";

export function aiGatewayOptedIn() {
  const raw = String(process.env.COVE_ENABLE_AI_GATEWAY || "").trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export function detectGatewayConfig() {
  if (process.env.OPENROUTER_API_KEY && process.env.OPENROUTER_BASE_URL) {
    return {
      backend: "openrouter",
      apiKey: process.env.OPENROUTER_API_KEY,
      baseUrl: process.env.OPENROUTER_BASE_URL.replace(/\/+$/, ""),
      model: process.env.COVE_AI_GATEWAY_MODEL || process.env.COVE_OPENROUTER_MODEL || "openrouter/auto",
    };
  }
  if (process.env.OPENAI_API_KEY && process.env.OPENAI_BASE_URL) {
    return {
      backend: "openai",
      apiKey: process.env.OPENAI_API_KEY,
      baseUrl: process.env.OPENAI_BASE_URL.replace(/\/+$/, ""),
      model: process.env.COVE_AI_GATEWAY_MODEL || process.env.COVE_OPENAI_MODEL || "gpt-4o-mini",
    };
  }
  if (process.env.ANTHROPIC_API_KEY && process.env.ANTHROPIC_BASE_URL) {
    return {
      backend: "anthropic",
      apiKey: process.env.ANTHROPIC_API_KEY,
      baseUrl: process.env.ANTHROPIC_BASE_URL.replace(/\/+$/, ""),
      model: process.env.COVE_AI_GATEWAY_MODEL || process.env.COVE_ANTHROPIC_MODEL || "claude-sonnet-4-6",
    };
  }
  if (process.env.GEMINI_API_KEY && process.env.GOOGLE_GEMINI_BASE_URL) {
    return {
      backend: "google",
      apiKey: process.env.GEMINI_API_KEY,
      baseUrl: process.env.GOOGLE_GEMINI_BASE_URL.replace(/\/+$/, ""),
      model: process.env.COVE_AI_GATEWAY_MODEL || process.env.COVE_GEMINI_MODEL || "gemini-2.5-flash",
    };
  }
  if (process.env.NETLIFY_AI_GATEWAY_KEY && process.env.NETLIFY_AI_GATEWAY_URL) {
    return {
      backend: "openai",
      apiKey: process.env.NETLIFY_AI_GATEWAY_KEY,
      baseUrl: process.env.NETLIFY_AI_GATEWAY_URL.replace(/\/+$/, ""),
      model: process.env.COVE_AI_GATEWAY_MODEL || "gpt-4o-mini",
    };
  }
  return null;
}

export function detectNetlifyRuntime() {
  const gw = detectGatewayConfig();
  const optedIn = aiGatewayOptedIn();
  const isDev = String(process.env.NETLIFY_DEV || "").toLowerCase() === "true";
  const isDeployed = Boolean((process.env.NETLIFY || process.env.DEPLOY_ID) && !isDev);
  return {
    deployed: isDeployed,
    context: process.env.CONTEXT || (isDev ? "dev" : "local"),
    siteName: process.env.SITE_NAME || null,
    aiGatewayDetected: Boolean(gw),
    aiGatewayBackend: gw ? gw.backend : null,
    aiGatewayOptedIn: optedIn,
    aiGatewayEnabled: optedIn && Boolean(gw),
    blobsContext: Boolean(process.env.NETLIFY_BLOBS_CONTEXT),
    nodeVersion: process.version,
  };
}

export class NetlifyAiGatewayProvider {
  constructor() {
    this.id = "netlify-ai-gateway";
    this.label = "Netlify AI Gateway";
    this.kind = "gateway";
    this.auth = "platform";
  }

  async available() {
    if (!aiGatewayOptedIn()) {
      return {
        ok: false,
        reason: "Netlify AI Gateway is disabled by default. Set COVE_ENABLE_AI_GATEWAY=1 on a deployed Netlify site to opt in.",
      };
    }
    const cfg = detectGatewayConfig();
    if (!cfg) {
      return {
        ok: false,
        reason: "Netlify AI Gateway environment variables were not detected in this runtime (requires a credit-based site with at least one production deploy).",
      };
    }
    return { ok: true, backend: cfg.backend, model: cfg.model };
  }

  async *stream({ systemPrompt, signal, timeoutMs }) {
    const ready = await this.available();
    if (!ready.ok) throw new ProviderError(ready.reason, 503);
    const cfg = detectGatewayConfig();
    const prompt = String(systemPrompt || "");
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeoutMs || LIMITS.chatTimeoutMs);
    if (signal) {
      if (signal.aborted) abort.abort();
      else signal.addEventListener("abort", () => abort.abort(), { once: true });
    }

    try {
      let res;
      if (cfg.backend === "anthropic") {
        res = await fetch(`${cfg.baseUrl}/v1/messages`, {
          method: "POST",
          signal: abort.signal,
          headers: {
            "content-type": "application/json",
            "x-api-key": cfg.apiKey,
            "anthropic-version": "2023-06-01",
          },
          body: JSON.stringify({
            model: cfg.model,
            max_tokens: 4096,
            system: "You are Cove, a fan-made community Netlify guide.",
            messages: [{ role: "user", content: prompt }],
            stream: true,
          }),
        });
      } else if (cfg.backend === "google") {
        const url = `${cfg.baseUrl}/v1beta/models/${encodeURIComponent(cfg.model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(cfg.apiKey)}`;
        res = await fetch(url, {
          method: "POST",
          signal: abort.signal,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }] }),
        });
      } else {
        const endpoint = cfg.baseUrl.endsWith("/chat/completions")
          ? cfg.baseUrl
          : `${cfg.baseUrl}/chat/completions`;
        res = await fetch(endpoint, {
          method: "POST",
          signal: abort.signal,
          headers: {
            authorization: `Bearer ${cfg.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: cfg.model,
            stream: true,
            messages: [
              { role: "system", content: "You are Cove, a fan-made community Netlify guide." },
              { role: "user", content: prompt },
            ],
          }),
        });
      }

      if (!res.ok) {
        let detail = "";
        try {
          const parsed = JSON.parse(await res.text());
          detail = parsed?.error?.message || parsed?.message || "";
        } catch {
          /* ignore */
        }
        const clean = String(detail).replace(/\s+/g, " ").trim().slice(0, 180);
        throw new ProviderError(
          clean ? `Netlify AI Gateway (${cfg.backend}) returned ${res.status}: ${clean}` : `Netlify AI Gateway (${cfg.backend}) returned ${res.status}.`,
          res.status,
        );
      }

      let produced = false;
      for await (const delta of iterateSse(res)) {
        produced = true;
        yield delta;
      }
      if (!produced) throw new ProviderError("Netlify AI Gateway returned an empty answer.");
    } finally {
      clearTimeout(timer);
    }
  }
}
