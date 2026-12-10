/**
 * Interactive In-Browser Netlify Developer Workbench & Grounded Docs Explorer.
 * Powered by the shared deterministic engine in ./tools-engine.js (100% client-side,
 * zero external dependencies; identical logic also backs /api/tools/* and scripts/cove-audit.mjs).
 */
import {
  autoFixNetlifyToml,
  convertRedirectsToToml,
  convertTomlRedirectsToFile,
  generateNetlifyToml,
  inspectHeaders,
  lintNetlifyToml,
  simulateRedirects,
} from "./tools-engine.js";

const wbRoot = document.getElementById("workbench");

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function gradeClass(grade) {
  if (grade === "A+" || grade === "A") return "is-ok";
  if (grade === "B" || grade === "C") return "is-warn";
  return "is-error";
}

/* =========================================================
   Tab Switching
   ========================================================= */
const VALID_TOOLS = ["toml", "redirects", "headers", "cli"];

function openTool(name) {
  if (!wbRoot) return;
  const valid = VALID_TOOLS.includes(name) ? name : "toml";
  wbRoot.querySelectorAll("[data-wb-tab]").forEach((btn) => {
    const on = btn.dataset.wbTab === valid;
    btn.classList.toggle("is-active", on);
    btn.setAttribute("aria-selected", String(on));
  });
  VALID_TOOLS.forEach((id) => {
    const panel = document.getElementById(`wb-panel-${id}`);
    if (panel) panel.hidden = id !== valid;
  });
  window.CoveMascot?.playTone?.("click");
}

if (wbRoot) {
  wbRoot.querySelectorAll("[data-wb-tab]").forEach((btn) => {
    btn.addEventListener("click", () => openTool(btn.dataset.wbTab));
  });

  document.querySelectorAll("[data-open-tool]").forEach((btn) => {
    btn.addEventListener("click", () => {
      openTool(btn.dataset.openTool);
      wbRoot.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  });

  /* =========================================================
     Tool 1: netlify.toml Studio, Auditor & Auto-Fixer
     ========================================================= */
  const BROKEN_SAMPLE = `[build]
  command = "npm run build"

[build.environment]
  NODE_VERSION = "16"

[functions]
  node_bundler = "esbuild"

[[redirects]]
  from = "/*"
  to = "/index.html"
  status = 200

[[redirects]]
  from = "/api/*"
  to = "/.netlify/functions/:splat"
  status = 200
`;

  const TOML_PRESETS = {
    spa: { publish: "dist", command: "npm run build", node: "22", functions: "", apiProxy: false, spa: true, headers: true, cache: true, dev: false, previewContext: false },
    functions: { publish: "public", command: "npm run build", node: "22", functions: "netlify/functions", apiProxy: true, spa: true, headers: true, cache: false, dev: true, previewContext: false },
    server: { publish: "public", command: "npm run build", node: "24", functions: "netlify/functions", apiProxy: false, spa: true, headers: true, cache: true, dev: true, previewContext: true },
    edge: { publish: "dist", command: "npm run build", node: "22", functions: "netlify/functions", edgePath: "/api/edge/*", edgeFunction: "guard", apiProxy: false, spa: true, headers: true, cache: true, dev: true, previewContext: true },
    monorepo: { publish: "apps/web/dist", command: "npm run build --workspace=web", node: "22", functions: "apps/web/netlify/functions", apiProxy: true, spa: true, headers: true, cache: true, dev: false, previewContext: true },
  };

  let activePreset = "spa";
  const tomlEls = {
    publish: document.getElementById("toml-publish"),
    command: document.getElementById("toml-command"),
    node: document.getElementById("toml-node"),
    functions: document.getElementById("toml-functions"),
    apiProxy: document.getElementById("toml-api-proxy"),
    spa: document.getElementById("toml-spa"),
    headers: document.getElementById("toml-headers"),
    cache: document.getElementById("toml-cache"),
    dev: document.getElementById("toml-dev"),
    previewCtx: document.getElementById("toml-preview-ctx"),
    output: document.getElementById("toml-output"),
    lint: document.getElementById("toml-lint"),
    gradePill: document.getElementById("toml-grade-pill"),
    summaryMeta: document.getElementById("toml-summary-meta"),
    autofix: document.getElementById("toml-autofix"),
    copy: document.getElementById("toml-copy"),
    download: document.getElementById("toml-download"),
    ask: document.getElementById("toml-ask-cove"),
  };

  function renderTomlLint(raw) {
    const report = lintNetlifyToml(raw);
    if (tomlEls.gradePill) {
      tomlEls.gradePill.textContent = `Grade ${report.grade} · ${report.score}/100`;
      tomlEls.gradePill.className = `wb-score-pill ${gradeClass(report.grade)}`;
    }
    if (tomlEls.summaryMeta) {
      const s = report.summary;
      tomlEls.summaryMeta.textContent = `publish: ${s.publish || "(missing)"} · ${s.redirectCount} redirect${s.redirectCount === 1 ? "" : "s"} · ${s.headerCount} header block${s.headerCount === 1 ? "" : "s"}`;
    }
    if (tomlEls.autofix) {
      const fixable = report.issues.some((i) => ["MISSING_PUBLISH", "SHADOWED_REDIRECT", "NO_HEADERS"].includes(i.code));
      tomlEls.autofix.hidden = !fixable;
    }
    if (!tomlEls.lint) return;
    if (!report.issues.length) {
      tomlEls.lint.innerHTML = `<div class="lint-item is-ok"><span class="lint-badge">PASS</span><span>Valid netlify.toml — publish dir, security headers, runtime, and redirect ordering are clean.</span></div>`;
      return;
    }
    tomlEls.lint.innerHTML = report.issues
      .map((item) => `<div class="lint-item is-${escapeHtml(item.level)}"><span class="lint-badge">${escapeHtml(item.level.toUpperCase())}</span><span>${escapeHtml(item.msg)}</span></div>`)
      .join("");
  }

  function generateTomlFromForm() {
    const presetMeta = TOML_PRESETS[activePreset] || {};
    const text = generateNetlifyToml({
      publish: tomlEls.publish?.value || "dist",
      command: tomlEls.command?.value || "",
      node: tomlEls.node?.value || "",
      functions: tomlEls.functions?.value || "",
      edgePath: presetMeta.edgePath || "",
      edgeFunction: presetMeta.edgeFunction || "",
      apiProxy: Boolean(tomlEls.apiProxy?.checked),
      spa: Boolean(tomlEls.spa?.checked),
      headers: Boolean(tomlEls.headers?.checked),
      cache: Boolean(tomlEls.cache?.checked),
      dev: Boolean(tomlEls.dev?.checked),
      previewContext: Boolean(tomlEls.previewCtx?.checked),
    });
    if (tomlEls.output) tomlEls.output.value = text;
    renderTomlLint(text);
  }

  function loadTomlIntoStudio(raw) {
    openTool("toml");
    if (tomlEls.output) {
      tomlEls.output.value = String(raw || "").trim() + "\n";
      renderTomlLint(tomlEls.output.value);
    }
    wbRoot.scrollIntoView({ behavior: "smooth", block: "start" });
    window.CoveMascot?.say?.("Loaded netlify.toml into Studio and ran deterministic audit.");
  }

  document.getElementById("toml-presets")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-preset]");
    if (!btn) return;
    const key = btn.dataset.preset;
    document.querySelectorAll("#toml-presets .chip-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
    if (key === "broken") {
      if (tomlEls.output) tomlEls.output.value = BROKEN_SAMPLE;
      renderTomlLint(BROKEN_SAMPLE);
      window.CoveMascot?.say?.("Loaded a misconfigured netlify.toml sample — click Auto-Fix to repair it.");
      return;
    }
    const preset = TOML_PRESETS[key];
    if (!preset) return;
    activePreset = key;
    if (tomlEls.publish) tomlEls.publish.value = preset.publish;
    if (tomlEls.command) tomlEls.command.value = preset.command;
    if (tomlEls.node) tomlEls.node.value = preset.node;
    if (tomlEls.functions) tomlEls.functions.value = preset.functions;
    if (tomlEls.apiProxy) tomlEls.apiProxy.checked = Boolean(preset.apiProxy);
    if (tomlEls.spa) tomlEls.spa.checked = Boolean(preset.spa);
    if (tomlEls.headers) tomlEls.headers.checked = Boolean(preset.headers);
    if (tomlEls.cache) tomlEls.cache.checked = Boolean(preset.cache);
    if (tomlEls.dev) tomlEls.dev.checked = Boolean(preset.dev);
    if (tomlEls.previewCtx) tomlEls.previewCtx.checked = Boolean(preset.previewContext);
    generateTomlFromForm();
  });

  [
    tomlEls.publish, tomlEls.command, tomlEls.node, tomlEls.functions,
    tomlEls.apiProxy, tomlEls.spa, tomlEls.headers, tomlEls.cache, tomlEls.dev, tomlEls.previewCtx,
  ]
    .filter(Boolean)
    .forEach((el) => el.addEventListener("input", generateTomlFromForm));

  tomlEls.output?.addEventListener("input", () => renderTomlLint(tomlEls.output.value));

  tomlEls.autofix?.addEventListener("click", () => {
    if (!tomlEls.output) return;
    const { fixed, changes } = autoFixNetlifyToml(tomlEls.output.value);
    tomlEls.output.value = fixed;
    renderTomlLint(fixed);
    window.CoveMascot?.setMood?.("success", {
      speech: changes.length ? `Auto-fixed ${changes.length} issue(s): ${changes[0]}` : "Config already clean.",
    });
  });

  tomlEls.copy?.addEventListener("click", async () => {
    if (!tomlEls.output) return;
    await navigator.clipboard.writeText(tomlEls.output.value).catch(() => {});
    tomlEls.copy.textContent = "Copied ✓";
    window.CoveMascot?.playTone?.("success");
    window.setTimeout(() => { tomlEls.copy.textContent = "Copy"; }, 1400);
  });

  tomlEls.download?.addEventListener("click", () => {
    if (!tomlEls.output) return;
    const blob = new Blob([tomlEls.output.value], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "netlify.toml";
    a.click();
    URL.revokeObjectURL(url);
    window.CoveMascot?.say?.("Downloaded netlify.toml — drop it into your repository root.");
  });

  tomlEls.ask?.addEventListener("click", () => {
    const content = tomlEls.output?.value || "";
    window.CoveAsk?.(`Review this netlify.toml for any edge cases or improvements:\n\n\`\`\`toml\n${content.trim()}\n\`\`\``);
  });

  /* =========================================================
     Tool 2: Redirect & Rewrite Simulator + TOML Transpiler
     ========================================================= */
  const redirEls = {
    path: document.getElementById("redir-test-path"),
    rules: document.getElementById("redir-rules"),
    staticExists: document.getElementById("redir-static-exists"),
    country: document.getElementById("redir-country"),
    run: document.getElementById("redir-run"),
    convert: document.getElementById("redir-convert"),
    result: document.getElementById("redir-result"),
    ask: document.getElementById("redir-ask-cove"),
  };

  function syncConvertLabel() {
    if (!redirEls.convert || !redirEls.rules) return;
    const isToml = /\[\[redirects\]\]/.test(redirEls.rules.value);
    redirEls.convert.textContent = isToml ? "To _redirects" : "To netlify.toml";
  }

  function runRedirectSimulation() {
    if (!redirEls.result) return;
    syncConvertLabel();
    const rawRules = redirEls.rules?.value || "";
    const reqInput = (redirEls.path?.value || "/").trim() || "/";
    const sim = simulateRedirects(rawRules, reqInput, {
      staticFileExists: Boolean(redirEls.staticExists?.checked),
      country: redirEls.country?.value || "",
    });

    const warningsHtml = sim.warnings
      .map((w) => `<div class="lint-item is-warn"><span class="lint-badge">WARN</span><span>${escapeHtml(w)}</span></div>`)
      .join("");

    let summaryHtml = "";
    if (!sim.matched) {
      summaryHtml = `
        <div class="sim-summary is-miss">
          <p class="eyebrow">${sim.staticShadowed ? "STATIC FILE SHADOWED NON-FORCED RULE" : "NO RULE MATCHED"}</p>
          <h3><code>${escapeHtml(sim.requestPath)}</code> → ${sim.staticShadowed ? "Static file served directly" : "Static file lookup (or 404.html)"}</h3>
          <p>${sim.staticShadowed
            ? "A rule matched this path, but because a static file exists and the rule is not forced (<code>!</code> / <code>force = true</code>), Netlify serves the static file."
            : "Netlify will serve a matching file from your publish directory, or <code>404.html</code> if none exists."}</p>
        </div>`;
    } else {
      const { rule, target, params } = sim.winner;
      const mode = rule.status === 200 ? "Internal Rewrite (URL stays the same)" : `HTTP ${rule.status} Redirect`;
      const forceNote = rule.force ? "Forced (!) — overrides existing static files." : "Standard — only runs if no static file exists at this path.";
      const paramEntries = Object.entries(params || {});
      const paramHtml = paramEntries.length
        ? `<div class="sim-params">${paramEntries.map(([k, v]) => `<span><code>:${escapeHtml(k)}</code> = <strong>${escapeHtml(v || "(empty)")}</strong></span>`).join("")}</div>`
        : "";
      summaryHtml = `
        <div class="sim-summary is-hit">
          <p class="eyebrow">MATCHED LINE ${rule.lineNo} · ${escapeHtml(mode)}</p>
          <h3><code>${escapeHtml(reqInput)}</code> → <code>${escapeHtml(target)}</code></h3>
          <div class="sim-meta">
            <span class="sim-pill">Status ${rule.status}${rule.force ? "!" : ""}</span>
            <span>${escapeHtml(forceNote)}</span>
          </div>
          ${paramHtml}
        </div>`;
    }

    const traceRows = sim.trace
      .slice(0, 12)
      .map((t) => {
        const badgeClass =
          t.outcome === "MATCH" ? "is-ok"
            : t.outcome === "SHADOWED" || t.outcome === "SHADOWED_BY_FILE" || t.outcome === "INVALID" ? "is-warn"
              : "is-muted";
        return `<li class="trace-row">
          <span class="trace-badge ${badgeClass}">${escapeHtml(t.outcome)}</span>
          <span class="trace-line">L${t.lineNo}</span>
          <span class="trace-text"><code>${escapeHtml(t.raw)}</code><small>${escapeHtml(t.reason)}</small></span>
        </li>`;
      })
      .join("");

    redirEls.result.innerHTML = `
      ${summaryHtml}
      ${warningsHtml}
      <div class="trace-block">
        <p class="eyebrow">EVALUATION TRACE (${sim.ruleCount} RULES)</p>
        <ol class="trace-list">${traceRows || '<li class="trace-row"><span class="trace-text"><small>No rules to evaluate.</small></span></li>'}</ol>
      </div>`;
  }

  function loadRedirectsIntoSimulator(raw) {
    openTool("redirects");
    if (redirEls.rules) {
      redirEls.rules.value = String(raw || "").trim();
      runRedirectSimulation();
    }
    wbRoot.scrollIntoView({ behavior: "smooth", block: "start" });
    window.CoveMascot?.say?.("Loaded redirect rules into Simulator.");
  }

  document.getElementById("redir-samples")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-path]");
    if (!btn || !redirEls.path) return;
    redirEls.path.value = btn.dataset.path;
    if (btn.dataset.path === "/promo" && redirEls.country && !redirEls.country.value) {
      redirEls.country.value = "us";
    }
    runRedirectSimulation();
  });
  redirEls.run?.addEventListener("click", runRedirectSimulation);
  redirEls.path?.addEventListener("input", runRedirectSimulation);
  redirEls.rules?.addEventListener("input", runRedirectSimulation);
  redirEls.staticExists?.addEventListener("change", runRedirectSimulation);
  redirEls.country?.addEventListener("change", runRedirectSimulation);

  redirEls.convert?.addEventListener("click", () => {
    if (!redirEls.rules) return;
    const isToml = /\[\[redirects\]\]/.test(redirEls.rules.value);
    redirEls.rules.value = isToml
      ? convertTomlRedirectsToFile(redirEls.rules.value).trim()
      : convertRedirectsToToml(redirEls.rules.value).trim();
    runRedirectSimulation();
    window.CoveMascot?.playTone?.("click");
    window.CoveMascot?.say?.(isToml ? "Converted [[redirects]] TOML into _redirects format." : "Converted _redirects lines into netlify.toml [[redirects]] format.");
  });

  redirEls.ask?.addEventListener("click", () => {
    const rules = redirEls.rules?.value || "";
    const path = redirEls.path?.value || "/";
    window.CoveAsk?.(`Check my Netlify redirect rules for path \`${path}\`:\n\n\`\`\`text\n${rules.trim()}\n\`\`\``);
  });

  /* =========================================================
     Tool 3: Headers & Security Inspector
     ========================================================= */
  const hdrEls = {
    path: document.getElementById("hdr-test-path"),
    rules: document.getElementById("hdr-rules"),
    run: document.getElementById("hdr-run"),
    importStudio: document.getElementById("hdr-import-studio"),
    result: document.getElementById("hdr-result"),
    ask: document.getElementById("hdr-ask-cove"),
  };

  function runHeaderInspection() {
    if (!hdrEls.result) return;
    const reqPath = (hdrEls.path?.value || "/").trim() || "/";
    const raw = hdrEls.rules?.value || "";
    const report = inspectHeaders(raw, reqPath);

    const effEntries = Object.entries(report.effectiveHeaders);
    const headersCode = effEntries.length
      ? effEntries.map(([k, v]) => `${k}: ${v}`).join("\n")
      : "(no matching headers for this route)";

    const checksHtml = report.checks
      .map((c) => `<div class="lint-item is-${c.ok ? "ok" : c.level}"><span class="lint-badge">${c.ok ? "PASS" : c.level.toUpperCase()}</span><span><strong>${escapeHtml(c.header)}</strong> — ${escapeHtml(c.msg)}</span></div>`)
      .join("");

    const warningsHtml = report.warnings
      .map((w) => `<div class="lint-item is-warn"><span class="lint-badge">CACHE</span><span>${escapeHtml(w)}</span></div>`)
      .join("");

    hdrEls.result.innerHTML = `
      <div class="sim-summary is-hit">
        <div class="hdr-grade-row">
          <div>
            <p class="eyebrow">MATCHED ${report.matchedCount} BLOCK${report.matchedCount === 1 ? "" : "S"} FOR ${escapeHtml(report.requestPath)}</p>
            <h3>Effective Response Headers</h3>
          </div>
          <span class="wb-score-pill ${gradeClass(report.grade)}">Grade ${escapeHtml(report.grade)} · ${report.score}/100</span>
        </div>
        <pre class="hdr-preview"><code>${escapeHtml(headersCode)}</code></pre>
      </div>
      ${warningsHtml}
      <div class="wb-lint-box">${checksHtml}</div>`;
  }

  document.getElementById("hdr-samples")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-hdr-path]");
    if (!btn || !hdrEls.path) return;
    hdrEls.path.value = btn.dataset.hdrPath;
    runHeaderInspection();
  });
  hdrEls.run?.addEventListener("click", runHeaderInspection);
  hdrEls.path?.addEventListener("input", runHeaderInspection);
  hdrEls.rules?.addEventListener("input", runHeaderInspection);
  hdrEls.importStudio?.addEventListener("click", () => {
    if (!hdrEls.rules || !tomlEls.output) return;
    hdrEls.rules.value = tomlEls.output.value;
    runHeaderInspection();
    window.CoveMascot?.say?.("Imported [[headers]] rules from netlify.toml Studio.");
  });
  hdrEls.ask?.addEventListener("click", () => {
    const raw = hdrEls.rules?.value || "";
    const path = hdrEls.path?.value || "/";
    window.CoveAsk?.(`Audit these Netlify headers for route \`${path}\`:\n\n\`\`\`text\n${raw.trim()}\n\`\`\``);
  });

  /* =========================================================
     Tool 4: Expanded Netlify CLI Command Forge
     ========================================================= */
  const CLI_SPECS = {
    dev: {
      base: "netlify dev",
      desc: "Runs your local dev server with Netlify Functions, Edge Functions, Netlify Server, redirects, and env vars injected.",
      params: [
        { id: "port", label: "Local port", value: "8888", format: (v) => (v ? `--port ${v}` : "") },
        { id: "liveSub", label: "Live subdomain (optional)", value: "", format: (v) => (v ? `--live=${v}` : "") },
      ],
      flags: [
        { id: "live", flag: "--live", label: "Share via temporary public .netlify.live tunnel", on: false },
        { id: "no-open", flag: "--no-open", label: "Do not auto-open browser tab", on: true },
        { id: "offline", flag: "--offline", label: "Skip remote Netlify API calls", on: false },
      ],
    },
    deploy: {
      base: "netlify deploy",
      desc: "Uploads a build folder as a draft preview URL (or live production site with --prod). Link the folder first.",
      params: [
        { id: "dir", label: "Publish directory", value: "dist", format: (v) => (v ? `--dir=${v}` : "") },
        { id: "alias", label: "Draft alias (optional)", value: "", format: (v) => (v ? `--alias ${v}` : "") },
      ],
      flags: [
        { id: "prod", flag: "--prod", label: "Deploy directly to production URL", on: false },
        { id: "build", flag: "--build", label: "Run build command before deploying", on: false },
        { id: "json", flag: "--json", label: "Output machine-readable JSON", on: false },
      ],
    },
    functions: {
      base: "netlify functions:invoke",
      desc: "Invoke a serverless function locally against a running `netlify dev` server with an optional JSON payload.",
      params: [
        { id: "fn", label: "Function name", value: "hello", format: (v) => v || "hello" },
      ],
      flags: [
        { id: "payload", flag: '--payload \'{"ping":true}\'', label: "Send JSON request body", on: true },
        { id: "no-identity", flag: "--no-identity", label: "Simulate unauthenticated request", on: false },
      ],
    },
    env: {
      base: "netlify env:set",
      desc: "Set or inspect environment variables across deploy contexts. Always use --secret for API keys.",
      params: [
        { id: "key", label: "Variable name", value: "API_SECRET", format: (v) => v || "API_SECRET" },
        { id: "val", label: "Value", value: '"<value>"', format: (v) => v || '"<value>"' },
      ],
      flags: [
        { id: "secret", flag: "--secret", label: "Mark as secret (masked in UI & logs)", on: true },
        { id: "context", flag: "--context production", label: "Scope to production context", on: true },
      ],
    },
    blobs: {
      base: "netlify blobs:list",
      desc: "Inspect and manage Netlify Blobs key-value stores directly from the CLI.",
      params: [
        { id: "store", label: "Blob store name", value: "cove-cache", format: (v) => v || "cove-cache" },
      ],
      flags: [
        { id: "json", flag: "--json", label: "Output JSON list", on: false },
      ],
    },
    login: {
      base: "netlify login",
      desc: "Agent-friendly CLI authentication: `--request` prints an approval URL instead of opening a local browser window.",
      params: [
        { id: "msg", label: "Request message", value: "CI deploy session", format: (v) => (v ? `--request "${v}"` : "--request") },
      ],
      flags: [
        { id: "json", flag: "--json", label: "Emit ticket ID & URL as JSON", on: true },
      ],
    },
    init: {
      base: "netlify init",
      desc: "Configure continuous deployment and optionally skip Netlify AI skills / MCP auto-setup.",
      params: [
        { id: "filter", label: "Monorepo workspace (optional)", value: "", format: (v) => (v ? `--filter ${v}` : "") },
      ],
      flags: [
        { id: "skip-agent", flag: "--skip-agent-setup", label: "Skip Netlify AI agent skill installation", on: false },
        { id: "skip-mcp", flag: "--skip-mcp-setup", label: "Skip Netlify MCP server setup", on: false },
      ],
    },
  };

  let activeCli = "dev";
  const cliParamsHost = document.getElementById("cli-params");
  const cliFlagsHost = document.getElementById("cli-flags");
  const cliPreview = document.getElementById("cli-preview");
  const cliExplain = document.getElementById("cli-explain");
  const cliCopy = document.getElementById("cli-copy");
  const cliAsk = document.getElementById("cli-ask-cove");

  function renderCliControls() {
    const spec = CLI_SPECS[activeCli];
    if (!spec) return;
    if (cliParamsHost) {
      cliParamsHost.innerHTML = (spec.params || [])
        .map((p) => `
          <label class="wb-field">
            <span>${escapeHtml(p.label)}</span>
            <input type="text" data-cli-param="${escapeHtml(p.id)}" value="${escapeHtml(p.value)}" />
          </label>`)
        .join("");
    }
    if (cliFlagsHost) {
      cliFlagsHost.innerHTML = spec.flags
        .map((f) => `
          <label class="wb-toggle">
            <input type="checkbox" data-cli-flag="${escapeHtml(f.id)}" ${f.on ? "checked" : ""} />
            <span><code>${escapeHtml(f.flag)}</code> — ${escapeHtml(f.label)}</span>
          </label>`)
        .join("");
    }
    updateCliPreview();
  }

  function updateCliPreview() {
    const spec = CLI_SPECS[activeCli];
    if (!spec) return;
    const paramParts = (spec.params || [])
      .map((p) => p.format(String(p.value || "").trim()))
      .filter(Boolean);
    const activeFlags = spec.flags
      .filter((f) => f.on)
      .filter((f) => !(activeCli === "dev" && f.id === "live" && paramParts.some((p) => p.startsWith("--live="))))
      .map((f) => f.flag);
    const cmd = [spec.base, ...paramParts, ...activeFlags].join(" ");
    if (cliPreview) cliPreview.textContent = cmd;
    if (cliExplain) {
      cliExplain.innerHTML = `<p>${escapeHtml(spec.desc)}</p>`;
    }
  }

  document.getElementById("cli-commands")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cmd]");
    if (!btn || !CLI_SPECS[btn.dataset.cmd]) return;
    activeCli = btn.dataset.cmd;
    document.querySelectorAll("#cli-commands .chip-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
    renderCliControls();
  });

  cliParamsHost?.addEventListener("input", (e) => {
    const input = e.target.closest("[data-cli-param]");
    if (!input) return;
    const param = CLI_SPECS[activeCli]?.params?.find((p) => p.id === input.dataset.cliParam);
    if (param) param.value = input.value;
    updateCliPreview();
  });

  cliFlagsHost?.addEventListener("change", (e) => {
    const box = e.target.closest("[data-cli-flag]");
    if (!box) return;
    const item = CLI_SPECS[activeCli]?.flags.find((f) => f.id === box.dataset.cliFlag);
    if (item) item.on = box.checked;
    updateCliPreview();
  });

  cliCopy?.addEventListener("click", async () => {
    const text = cliPreview?.textContent || "";
    await navigator.clipboard.writeText(text).catch(() => {});
    cliCopy.textContent = "Copied ✓";
    window.CoveMascot?.playTone?.("success");
    window.setTimeout(() => { cliCopy.textContent = "Copy"; }, 1400);
  });

  cliAsk?.addEventListener("click", () => {
    const cmd = cliPreview?.textContent || "netlify dev";
    window.CoveAsk?.(`Explain what \`${cmd}\` does and any flags or gotchas I should know.`);
  });

  /* Initial Render */
  generateTomlFromForm();
  runRedirectSimulation();
  runHeaderInspection();
  renderCliControls();

  window.CoveWorkbench = {
    openTool,
    loadTomlIntoStudio,
    loadRedirectsIntoSimulator,
  };
}

/* =========================================================
   Grounded Documentation Explorer & Reference Tabs (#docs)
   ========================================================= */
const docsSearch = document.getElementById("docs-search");
const docsFilters = document.getElementById("docs-filters");
const docsMeta = document.getElementById("docs-results-meta");
const docsResults = document.getElementById("docs-results");

const OFFLINE_DOCS_FALLBACK = [
  { kind: "verified-claim", id: "dev-help-live", title: "netlify dev --help", url: "/netlify-ai.md", snippet: "`netlify dev --live` starts a public live session (.netlify.live tunnel) from your local dev server rather than a production deploy." },
  { kind: "verified-claim", id: "login-help", title: "netlify login --help", url: "/netlify-ai.md", snippet: "`netlify login --request` is the agent-friendly login path: it prints an approval URL instead of waiting on a local browser window." },
  { kind: "verified-claim", id: "deploy-help", title: "netlify deploy --help", url: "/netlify-ai.md", snippet: "`netlify deploy` publishes a draft by default; add `--prod` for production. Link the folder first so it does not create an unintended site." },
  { kind: "official-source", id: "server", title: "Netlify Server overview", url: "https://docs.netlify.com/build/server/", snippet: "Long-running Node.js server primitive at netlify/server/index.ts supporting WebSockets and SSE." },
  { kind: "official-source", id: "redirects", title: "Redirects & Rewrites", url: "https://docs.netlify.com/manage/routing/redirects/overview/", snippet: "Rules evaluate top-to-bottom. Specific routes go above /* /index.html 200; use 301! or force = true to override static files." },
  { kind: "official-source", id: "blobs", title: "Netlify Blobs", url: "https://docs.netlify.com/build/data-and-storage/netlify-blobs/", snippet: "Zero-config key-value & binary object storage for Netlify Functions and Edge Functions via getStore()." },
];

function renderDocsResults(items, metaText) {
  if (docsMeta) docsMeta.textContent = metaText;
  if (!docsResults) return;
  if (!items.length) {
    docsResults.innerHTML = `<p class="docs-empty">No grounded claims or cached docs matched that query. Try <code>redirects</code>, <code>blobs</code>, <code>server</code>, <code>deploy</code>, or <code>cli</code>.</p>`;
    return;
  }
  docsResults.innerHTML = items
    .slice(0, 8)
    .map((item) => {
      const isClaim = item.kind === "verified-claim";
      const badge = isClaim ? "CLI VERIFIED" : "OFFICIAL DOC";
      const external = /^https?:\/\//i.test(item.url || "");
      const linkAttrs = external ? ' target="_blank" rel="noopener noreferrer"' : "";
      return `<article class="doc-card">
        <div class="doc-card-head">
          <span class="doc-badge ${isClaim ? "is-claim" : "is-source"}">${badge}</span>
          <a class="doc-link" href="${escapeHtml(item.url || "/netlify-ai.md")}"${linkAttrs}>${external ? "Open source ↗" : "View in /netlify-ai.md"}</a>
        </div>
        <h4>${escapeHtml(item.title)}</h4>
        <p>${escapeHtml(item.snippet)}</p>
        <div class="doc-card-foot">
          <button type="button" class="doc-ask-btn" data-doc-ask="Explain ${escapeHtml(item.title)} and show a practical example.">Ask Cove about this →</button>
        </div>
      </article>`;
    })
    .join("");
}

let docsDebounce = 0;
async function loadGroundedDocs(query = "") {
  const q = String(query || "").trim();
  try {
    const res = await fetch(`/api/knowledge?q=${encodeURIComponent(q)}&limit=8`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const meta = q
      ? `Showing ${data.matches.length} grounded match${data.matches.length === 1 ? "" : "es"} for "${q}" (${data.totalClaims} verified CLI claims · ${data.okCount || data.totalSources} official sources)`
      : `${data.totalClaims} verified CLI claims · ${data.okCount || data.totalSources} cached official Netlify sources`;
    renderDocsResults(data.matches || [], meta);
  } catch {
    const lower = q.toLowerCase();
    const filtered = lower
      ? OFFLINE_DOCS_FALLBACK.filter((d) => `${d.title} ${d.snippet} ${d.id}`.toLowerCase().includes(lower))
      : OFFLINE_DOCS_FALLBACK;
    renderDocsResults(filtered, `Offline knowledge snapshot · ${filtered.length} reference item${filtered.length === 1 ? "" : "s"}`);
  }
}

docsSearch?.addEventListener("input", () => {
  window.clearTimeout(docsDebounce);
  docsDebounce = window.setTimeout(() => loadGroundedDocs(docsSearch.value), 160);
});

docsFilters?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-doc-q]");
  if (!btn) return;
  docsFilters.querySelectorAll(".chip-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
  const q = btn.dataset.docQ || "";
  if (docsSearch) docsSearch.value = q;
  loadGroundedDocs(q);
});

docsResults?.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-doc-ask]");
  if (btn) window.CoveAsk?.(btn.dataset.docAsk);
});

/* Developer Reference Tabs (HTTP API / CLI Auditor / Slash Commands) */
document.querySelectorAll("[data-ref-tab]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const target = btn.dataset.refTab;
    document.querySelectorAll("[data-ref-tab]").forEach((b) => {
      const on = b.dataset.refTab === target;
      b.classList.toggle("is-active", on);
      b.setAttribute("aria-selected", String(on));
    });
    ["api", "cli", "slash"].forEach((id) => {
      const panel = document.getElementById(`ref-panel-${id}`);
      if (panel) panel.hidden = id !== target;
    });
  });
});

document.addEventListener("click", async (e) => {
  const copyBtn = e.target.closest("[data-copy-text]");
  if (!copyBtn) return;
  await navigator.clipboard.writeText(copyBtn.dataset.copyText || "").catch(() => {});
  const prev = copyBtn.textContent;
  copyBtn.textContent = "Copied ✓";
  window.CoveMascot?.playTone?.("click");
  window.setTimeout(() => { copyBtn.textContent = prev || "Copy"; }, 1400);
});

if (docsResults) {
  loadGroundedDocs("");
}
