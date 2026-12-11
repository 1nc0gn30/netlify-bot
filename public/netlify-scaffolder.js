/**
 * Cove 2026 Netlify Platform Code Scaffolder.
 *
 * Generates clean, copy/download-ready TypeScript and JavaScript starter files
 * matching current 2026 Netlify Web-Standard APIs:
 *   1. Netlify Function v2 (Request -> Response + config.path)
 *   2. Background Function (*-background, up to 15 min)
 *   3. Scheduled Function (cron schedule)
 *   4. Edge Function (Deno runtime + context.geo + context.next)
 *   5. Netlify Server (@netlify/server long-lived Node + SSE)
 *   6. Netlify Blobs (@netlify/blobs getStore CRUD)
 *   7. Netlify Database (@netlify/database Postgres query)
 *   8. Netlify AI Gateway Function (auto-injected OPENAI_BASE_URL / NETLIFY_AI_GATEWAY_URL)
 *   9. Netlify Async Workloads (@netlify/async-workloads durable step function)
 *  10. Netlify Forms (static HTML stub + SPA fetch submission)
 */

function safeIdent(name, fallback = "hello") {
  const clean = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || fallback;
}

function safeRoute(route, fallback = "/api/hello") {
  const clean = String(route || "").trim();
  if (!clean) return fallback;
  return clean.startsWith("/") ? clean : `/${clean}`;
}

export const SCAFFOLD_TEMPLATES = [
  {
    id: "function-v2",
    label: "Function v2 (API)",
    category: "Compute",
    desc: "Modern Web-Standard Netlify Function using Request/Response and inline route config.",
    defaultName: "hello",
    defaultRoute: "/api/hello",
    docsUrl: "https://docs.netlify.com/build/functions/get-started/",
    render({ name, route, lang }) {
      const fn = safeIdent(name, "hello");
      const path = safeRoute(route, `/api/${fn}`);
      const isTs = lang === "ts";
      const filename = `netlify/functions/${fn}.${isTs ? "ts" : "mjs"}`;
      const typeImport = isTs ? 'import type { Config, Context } from "@netlify/functions";\n\n' : "";
      const sig = isTs ? "async (req: Request, context: Context)" : "async (req, context)";
      const cfgType = isTs ? ": Config" : "";
      const code = `${typeImport}export default ${sig} => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204 });
  }

  const url = new URL(req.url);
  const who = url.searchParams.get("name") || "world";

  return Response.json(
    {
      ok: true,
      message: \`Hello, \${who}\`,
      country: context.geo?.country?.code ?? null,
      requestId: context.requestId ?? null,
    },
    { headers: { "cache-control": "no-store" } },
  );
};

export const config${cfgType} = {
  path: "${path}",
};
`;
      return { filename, lang: isTs ? "ts" : "js", code, install: isTs ? "npm i -D @netlify/functions" : "" };
    },
  },
  {
    id: "background-fn",
    label: "Background Function",
    category: "Compute",
    desc: "Asynchronous serverless function (*-background) returning HTTP 202 immediately with up to 15-minute execution.",
    defaultName: "process-webhook",
    defaultRoute: "/.netlify/functions/process-webhook-background",
    docsUrl: "https://docs.netlify.com/build/functions/background-functions/",
    render({ name, lang }) {
      const base = safeIdent(name, "process-webhook").replace(/-background$/, "");
      const isTs = lang === "ts";
      const filename = `netlify/functions/${base}-background.${isTs ? "ts" : "mjs"}`;
      const sig = isTs ? "async (req: Request)" : "async (req)";
      const code = `// The "-background" filename suffix instructs Netlify to return 202 Accepted
// immediately and execute this handler asynchronously for up to 15 minutes.
export default ${sig} => {
  const payload = await req.json().catch(() => ({}));
  console.log("[${base}-background] started", { keys: Object.keys(payload) });

  // Perform long-running report generation, media processing, or API sync here.
  console.log("[${base}-background] completed");
};
`;
      return { filename, lang: isTs ? "ts" : "js", code, install: "" };
    },
  },
  {
    id: "scheduled-fn",
    label: "Scheduled Cron Function",
    category: "Compute",
    desc: "Cron-triggered serverless function running on a UTC schedule without external schedulers.",
    defaultName: "nightly-sync",
    defaultRoute: "@hourly",
    docsUrl: "https://docs.netlify.com/build/functions/scheduled-functions/",
    render({ name, route, lang }) {
      const fn = safeIdent(name, "nightly-sync");
      const schedule = String(route || "").startsWith("@") || /\*/.test(String(route || "")) ? String(route).trim() : "0 */6 * * *";
      const isTs = lang === "ts";
      const filename = `netlify/functions/${fn}.${isTs ? "ts" : "mjs"}`;
      const typeImport = isTs ? 'import type { Config } from "@netlify/functions";\n\n' : "";
      const sig = isTs ? "async (req: Request)" : "async (req)";
      const cfgType = isTs ? ": Config" : "";
      const code = `${typeImport}export default ${sig} => {
  const { next_run } = await req.json().catch(() => ({ next_run: null }));
  console.log("[${fn}] tick", { ranAt: new Date().toISOString(), nextRun: next_run });
  // Run cache warming, feed refresh, or cleanup work here.
};

export const config${cfgType} = {
  schedule: "${schedule}",
};
`;
      return { filename, lang: isTs ? "ts" : "js", code, install: isTs ? "npm i -D @netlify/functions" : "" };
    },
  },
  {
    id: "edge-fn",
    label: "Edge Function",
    category: "Edge",
    desc: "Deno-powered edge middleware inspecting geolocation, cookies, and headers before origin response.",
    defaultName: "geo-guard",
    defaultRoute: "/api/*",
    docsUrl: "https://docs.netlify.com/build/edge-functions/get-started/",
    render({ name, route, lang }) {
      const fn = safeIdent(name, "geo-guard");
      const path = safeRoute(route, "/api/*");
      const isTs = lang === "ts";
      const filename = `netlify/edge-functions/${fn}.${isTs ? "ts" : "js"}`;
      const typeImport = isTs ? 'import type { Config, Context } from "@netlify/edge-functions";\n\n' : "";
      const sig = isTs ? "async (request: Request, context: Context)" : "async (request, context)";
      const cfgType = isTs ? ": Config" : "";
      const code = `${typeImport}export default ${sig} => {
  const country = context.geo?.country?.code ?? "UNKNOWN";
  const response = await context.next();

  // Attach edge telemetry without altering origin cache semantics
  response.headers.set("x-edge-country", country);
  response.headers.set("x-edge-fn", "${fn}");
  return response;
};

export const config${cfgType} = {
  path: "${path}",
};
`;
      return { filename, lang: isTs ? "ts" : "js", code, install: isTs ? "npm i -D @netlify/edge-functions" : "" };
    },
  },
  {
    id: "netlify-server",
    label: "Netlify Server (SSE)",
    category: "Server",
    desc: "Long-lived Node.js backend primitive at netlify/server/index supporting persistent connections & SSE.",
    defaultName: "index",
    defaultRoute: "/api/*",
    docsUrl: "https://docs.netlify.com/build/server/get-started/",
    render({ route, lang }) {
      const path = safeRoute(route, "/api/*");
      const isTs = lang === "ts";
      const filename = `netlify/server/index.${isTs ? "ts" : "mjs"}`;
      const sig = isTs ? "async (req: Request)" : "async (req)";
      const code = `import { onStart, onShutdown } from "@netlify/server";

let startedAt = new Date().toISOString();

onStart(async () => {
  startedAt = new Date().toISOString();
});

onShutdown(async ({ drained }) => {
  await drained;
});

export const config = {
  path: ["${path}"],
};

export default ${sig} => {
  const url = new URL(req.url);
  if (url.pathname.endsWith("/events")) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(\`data: \${JSON.stringify({ ok: true, startedAt })}\\n\\n\`));
        controller.close();
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return Response.json({ ok: true, runtime: "netlify-server", startedAt });
};
`;
      return { filename, lang: isTs ? "ts" : "js", code, install: "npm i @netlify/server" };
    },
  },
  {
    id: "blobs-store",
    label: "Netlify Blobs CRUD",
    category: "Storage",
    desc: "Zero-config key-value and JSON storage inside Functions via @netlify/blobs getStore().",
    defaultName: "kv-notes",
    defaultRoute: "/api/notes",
    docsUrl: "https://docs.netlify.com/build/data-and-storage/netlify-blobs/",
    render({ name, route, lang }) {
      const fn = safeIdent(name, "kv-notes");
      const path = safeRoute(route, "/api/notes");
      const isTs = lang === "ts";
      const filename = `netlify/functions/${fn}.${isTs ? "ts" : "mjs"}`;
      const typeImport = isTs ? 'import type { Config } from "@netlify/functions";\n' : "";
      const sig = isTs ? "async (req: Request)" : "async (req)";
      const cfgType = isTs ? ": Config" : "";
      const code = `${typeImport}import { getStore } from "@netlify/blobs";

export default ${sig} => {
  const store = getStore({ name: "${fn}", consistency: "strong" });
  const url = new URL(req.url);
  const key = url.searchParams.get("key") || "default";

  if (req.method === "POST") {
    const body = await req.json();
    await store.setJSON(key, { ...body, updatedAt: new Date().toISOString() });
    return Response.json({ ok: true, key }, { status: 201 });
  }

  const value = await store.get(key, { type: "json" });
  if (!value) return Response.json({ error: "Not found" }, { status: 404 });
  return Response.json({ ok: true, key, value });
};

export const config${cfgType} = {
  path: "${path}",
};
`;
      return { filename, lang: isTs ? "ts" : "js", code, install: "npm i @netlify/blobs" };
    },
  },
  {
    id: "netlify-database",
    label: "Netlify Database (Postgres)",
    category: "Storage",
    desc: "Managed Postgres function using @netlify/database with automatic Deploy Preview branching.",
    defaultName: "db-items",
    defaultRoute: "/api/items",
    docsUrl: "https://docs.netlify.com/build/data-and-storage/netlify-database/getting-started/",
    render({ name, route, lang }) {
      const fn = safeIdent(name, "db-items");
      const path = safeRoute(route, "/api/items");
      const isTs = lang === "ts";
      const filename = `netlify/functions/${fn}.${isTs ? "ts" : "mjs"}`;
      const typeImport = isTs ? 'import type { Config } from "@netlify/functions";\n' : "";
      const sig = isTs ? "async (req: Request)" : "async (req)";
      const cfgType = isTs ? ": Config" : "";
      const code = `${typeImport}import { neon } from "@netlify/database";

export default ${sig} => {
  // NETLIFY_DATABASE_URL is auto-injected per branch/Deploy Preview after \`netlify database init\`
  const sql = neon();

  if (req.method === "POST") {
    const { title } = await req.json();
    const rows = await sql\`INSERT INTO items (title) VALUES (\${title}) RETURNING id, title, created_at\`;
    return Response.json({ ok: true, item: rows[0] }, { status: 201 });
  }

  const items = await sql\`SELECT id, title, created_at FROM items ORDER BY created_at DESC LIMIT 25\`;
  return Response.json({ ok: true, items });
};

export const config${cfgType} = {
  path: "${path}",
};
`;
      return { filename, lang: isTs ? "ts" : "js", code, install: "netlify database init" };
    },
  },
  {
    id: "ai-gateway-fn",
    label: "AI Gateway Function",
    category: "AI",
    desc: "Zero-key LLM endpoint using Netlify AI Gateway's auto-injected base URL and credentials.",
    defaultName: "ai-ask",
    defaultRoute: "/api/ai/ask",
    docsUrl: "https://docs.netlify.com/build/ai-gateway/quickstart-for-ai-gateway/",
    render({ name, route, lang }) {
      const fn = safeIdent(name, "ai-ask");
      const path = safeRoute(route, "/api/ai/ask");
      const isTs = lang === "ts";
      const filename = `netlify/functions/${fn}.${isTs ? "ts" : "mjs"}`;
      const typeImport = isTs ? 'import type { Config } from "@netlify/functions";\n' : "";
      const sig = isTs ? "async (req: Request)" : "async (req)";
      const cfgType = isTs ? ": Config" : "";
      const code = `${typeImport}// Netlify auto-injects OPENAI_API_KEY + OPENAI_BASE_URL (and NETLIFY_AI_GATEWAY_*)
// after at least one production deploy on a credit-based plan.
export default ${sig} => {
  if (req.method !== "POST") return Response.json({ error: "POST required" }, { status: 405 });
  const baseUrl = process.env.OPENAI_BASE_URL || process.env.NETLIFY_AI_GATEWAY_URL;
  const apiKey = process.env.OPENAI_API_KEY || process.env.NETLIFY_AI_GATEWAY_KEY;
  if (!baseUrl || !apiKey) {
    return Response.json({ error: "AI Gateway requires a linked credit-based site with >= 1 production deploy." }, { status: 503 });
  }

  const { prompt } = await req.json().catch(() => ({ prompt: "" }));
  const upstream = await fetch(\`\${baseUrl.replace(/\\/+$/, "")}/chat/completions\`, {
    method: "POST",
    headers: { authorization: \`Bearer \${apiKey}\`, "content-type": "application/json" },
    body: JSON.stringify({
      model: process.env.AI_MODEL || "gpt-4o-mini",
      messages: [{ role: "user", content: String(prompt || "Hello").slice(0, 2000) }],
    }),
  });
  const data = await upstream.json();
  return Response.json({ ok: upstream.ok, reply: data.choices?.[0]?.message?.content || "" }, { status: upstream.status });
};

export const config${cfgType} = {
  path: "${path}",
};
`;
      return { filename, lang: isTs ? "ts" : "js", code, install: "netlify deploy --prod" };
    },
  },
  {
    id: "async-workload",
    label: "Async Workload",
    category: "Workflows",
    desc: "Event-driven durable multi-step background workflow with automatic retries via @netlify/async-workloads.",
    defaultName: "onboarding-flow",
    defaultRoute: "user.signed_up",
    docsUrl: "https://docs.netlify.com/build/async-workloads/multi-step-workloads/",
    render({ name, route, lang }) {
      const fn = safeIdent(name, "onboarding-flow");
      const eventName = String(route || "").replace(/^\//, "") || "user.signed_up";
      const isTs = lang === "ts";
      const filename = `netlify/functions/${fn}.${isTs ? "ts" : "mjs"}`;
      const typeImport = isTs ? 'import type { AsyncWorkloadConfig } from "@netlify/async-workloads";\n' : "";
      const cfgType = isTs ? ": AsyncWorkloadConfig" : "";
      const code = `${typeImport}import { asyncWorkloadFn } from "@netlify/async-workloads";

export default asyncWorkloadFn(async ({ eventData, step }) => {
  const user = await step.run("fetch-profile", async () => {
    return { email: eventData?.email || "dev@example.com", ready: true };
  });

  await step.sleep("wait-briefly", "5s");

  await step.run("send-welcome", async () => {
    console.log("[${fn}] welcoming", user.email);
    return { sent: true };
  });
});

export const asyncWorkloadConfig${cfgType} = {
  name: "${fn}",
  events: ["${eventName}"],
  maxRetries: 3,
};
`;
      return { filename, lang: isTs ? "ts" : "js", code, install: "npm i @netlify/async-workloads" };
    },
  },
  {
    id: "netlify-forms",
    label: "Netlify Form (SPA + HTML)",
    category: "Forms",
    desc: "Static detection stub + honeypot + AJAX submission snippet for React, Vue, or vanilla JS sites.",
    defaultName: "contact",
    defaultRoute: "/",
    docsUrl: "https://docs.netlify.com/manage/forms/setup/",
    render({ name }) {
      const formName = safeIdent(name, "contact");
      const filename = `public/forms-${formName}.html`;
      const code = `<!-- 1. Keep this hidden static stub in your publish dir so Netlify detects the form at deploy time -->
<form name="${formName}" data-netlify="true" netlify-honeypot="bot-field" hidden>
  <input type="text" name="bot-field" />
  <input type="text" name="name" />
  <input type="email" name="email" />
  <textarea name="message"></textarea>
</form>

<!-- 2. Submit from any SPA/JS handler using URL-encoded form-name -->
<script type="module">
  export async function submitNetlifyForm(fields) {
    const body = new URLSearchParams({ "form-name": "${formName}", ...fields });
    const res = await fetch("/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (!res.ok) throw new Error(\`Form submission failed (\${res.status})\`);
    return true;
  }
</script>
`;
      return { filename, lang: "html", code, install: "" };
    },
  },
];

export function generateScaffold(templateId, opts = {}) {
  const tpl = SCAFFOLD_TEMPLATES.find((t) => t.id === templateId) || SCAFFOLD_TEMPLATES[0];
  const lang = opts.lang === "ts" ? "ts" : "js";
  const name = opts.name || tpl.defaultName;
  const route = opts.route || tpl.defaultRoute;
  const built = tpl.render({ name, route, lang });
  return {
    id: tpl.id,
    label: tpl.label,
    category: tpl.category,
    desc: tpl.desc,
    docsUrl: tpl.docsUrl,
    ...built,
  };
}
