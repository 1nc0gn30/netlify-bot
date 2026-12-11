/**
 * Interactive In-Browser Netlify Developer Workbench & Grounded Docs Explorer.
 * Powered by the shared deterministic engine in ./tools-engine.js (100% client-side,
 * zero external dependencies; identical logic also backs /api/tools/* and scripts/cove-audit.mjs).
 */
import {
  CACHE_PRESETS,
  SCAFFOLD_TEMPLATES,
  auditEnvFile,
  autoFixNetlifyToml,
  buildImageCdnUrl,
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
  generateDnsBlueprint,
  generateNetlifyToml,
  generateScaffold,
  inspectHeaders,
  lintNetlifyToml,
  resolveContextConfig,
  simulateRedirects,
  simulateRedirectsBatch,
} from "./tools-engine.js";

const wbRoot = document.getElementById("workbench");

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatInlineCode(value) {
  return escapeHtml(value).replace(/`([^`]+)`/g, "<code>$1</code>");
}

function bindFileDrop(targetEl, onTextLoaded) {
  if (!targetEl) return;
  targetEl.addEventListener("dragover", (e) => {
    e.preventDefault();
    targetEl.classList.add("is-dragover");
  });
  ["dragleave", "dragend"].forEach((ev) => {
    targetEl.addEventListener(ev, () => targetEl.classList.remove("is-dragover"));
  });
  targetEl.addEventListener("drop", async (e) => {
    e.preventDefault();
    targetEl.classList.remove("is-dragover");
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const text = await file.text().catch(() => "");
    if (text) {
      onTextLoaded(text, file.name);
      window.CoveToast?.(`Loaded ${file.name} via drag & drop.`);
    }
  });
}

function gradeClass(grade) {
  if (grade === "A+" || grade === "A") return "is-ok";
  if (grade === "B" || grade === "C") return "is-warn";
  return "is-error";
}

/* =========================================================
   Tab Switching
   ========================================================= */
const VALID_TOOLS = ["toml", "redirects", "headers", "env", "diagnose", "scaffold", "cli"];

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
    splitBtn: document.getElementById("toml-split"),
    splitDrawer: document.getElementById("toml-split-drawer"),
    frameworkNote: document.getElementById("toml-framework-note"),
    ctxPills: document.getElementById("toml-context-pills"),
    ctxBody: document.getElementById("toml-context-body"),
    fileInput: document.getElementById("toml-file-input"),
    copyMd: document.getElementById("toml-copy-md"),
    copy: document.getElementById("toml-copy"),
    download: document.getElementById("toml-download"),
    ask: document.getElementById("toml-ask-cove"),
  };
  let activeDeployContext = "production";

  function renderContextCascade(raw) {
    if (!tomlEls.ctxBody) return;
    const resolved = resolveContextConfig(raw, activeDeployContext);
    if (tomlEls.ctxPills) {
      tomlEls.ctxPills.innerHTML = resolved.availableContexts
        .map((c) => `<button type="button" class="chip-btn${c === resolved.context ? " is-active" : ""}" data-ctx="${escapeHtml(c)}">${escapeHtml(c)}</button>`)
        .join("");
    }
    const rows = [
      ...Object.entries(resolved.build).map(([k, v]) => ({ key: k, val: String(v), src: resolved.buildSources[k] })),
      ...Object.entries(resolved.environment).map(([k, v]) => ({ key: `env.${k}`, val: String(v), src: resolved.envSources[k] })),
    ];
    const rowsHtml = rows.length
      ? rows
          .map((r) => `<div class="ctx-row"><code>${escapeHtml(r.key)}</code><span class="ctx-val">${escapeHtml(r.val)}</span><span class="ctx-src${r.src.startsWith("context.") ? " is-override" : ""}">${escapeHtml(r.src)}</span></div>`)
          .join("")
      : `<p class="wb-score-meta">No build or environment settings declared yet.</p>`;
    const warnHtml = resolved.warnings
      .map((w) => `<div class="ctx-warn">${formatInlineCode(w)}</div>`)
      .join("");
    tomlEls.ctxBody.innerHTML = `<div class="ctx-rows">${rowsHtml}</div>${warnHtml}`;
  }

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
      const fixable = report.issues.some((i) =>
        ["MISSING_PUBLISH", "SHADOWED_REDIRECT", "NO_HEADERS", "EOL_NODE_VERSION", "INVALID_BUNDLER"].includes(i.code),
      );
      tomlEls.autofix.hidden = !fixable;
    }
    renderContextCascade(raw);
    if (!tomlEls.lint) return;
    if (!report.issues.length) {
      tomlEls.lint.innerHTML = `<div class="lint-item is-ok"><span class="lint-badge">PASS</span><span>Valid netlify.toml — publish dir, security headers, runtime, and redirect ordering are clean.</span></div>`;
      return;
    }
    tomlEls.lint.innerHTML = report.issues
      .map((item) => `<div class="lint-item is-${escapeHtml(item.level)}"><span class="lint-badge">${escapeHtml(item.level.toUpperCase())}</span><span>${formatInlineCode(item.msg)}</span></div>`)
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

  function handleImportedTomlOrPackageJson(content, filename = "") {
    if (!tomlEls.output) return;
    const trimmed = String(content || "").trim();
    const looksJson = filename.toLowerCase().endsWith(".json") || (trimmed.startsWith("{") && trimmed.endsWith("}"));
    if (looksJson) {
      const detected = buildOptimalTomlFromPackageJson(trimmed);
      if (detected.ok) {
        tomlEls.output.value = detected.toml;
        renderTomlLint(detected.toml);
        if (tomlEls.frameworkNote) {
          tomlEls.frameworkNote.hidden = false;
          tomlEls.frameworkNote.innerHTML = `<span class="trace-badge is-ok">DETECTED: ${escapeHtml(detected.framework.label)}</span><span>${escapeHtml(detected.recommendations[0] || "Generated framework-safe netlify.toml.")}</span>`;
        }
        window.CoveToast?.(`Detected ${detected.framework.label} from ${filename || "package.json"} — generated optimal netlify.toml.`);
        return;
      }
    }
    if (tomlEls.frameworkNote) tomlEls.frameworkNote.hidden = true;
    tomlEls.output.value = content;
    renderTomlLint(content);
  }

  tomlEls.output?.addEventListener("input", () => renderTomlLint(tomlEls.output.value));
  tomlEls.output?.addEventListener("paste", (e) => {
    const text = e.clipboardData?.getData("text/plain") || "";
    const trimmed = text.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}") && /"(?:devDependencies|dependencies)"/.test(trimmed)) {
      e.preventDefault();
      handleImportedTomlOrPackageJson(trimmed, "package.json");
    }
  });
  bindFileDrop(tomlEls.output, (content, name) => {
    handleImportedTomlOrPackageJson(content, name);
  });

  tomlEls.ctxPills?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-ctx]");
    if (!btn) return;
    activeDeployContext = btn.dataset.ctx || "production";
    renderContextCascade(tomlEls.output?.value || "");
  });

  tomlEls.splitBtn?.addEventListener("click", () => {
    if (!tomlEls.splitDrawer || !tomlEls.output) return;
    if (!tomlEls.splitDrawer.hidden) {
      tomlEls.splitDrawer.hidden = true;
      return;
    }
    const split = extractSplitFiles(tomlEls.output.value);
    if (!split.redirectCount && !split.headerCount) {
      window.CoveToast?.("No [[redirects]] or [[headers]] blocks found to split.");
      return;
    }
    tomlEls.splitDrawer.hidden = false;
    tomlEls.splitDrawer.innerHTML = `
      <div class="split-head">
        <span>Extracted standalone publish files</span>
        <button type="button" class="btn-mini" id="toml-split-close">Close</button>
      </div>
      <div class="split-grid">
        ${split.redirectsText ? `<div><div class="split-label"><span>_redirects (${split.redirectCount})</span><button type="button" class="btn-mini" data-copy-text="${escapeHtml(split.redirectsText)}">Copy</button></div><pre class="hdr-preview"><code>${escapeHtml(split.redirectsText.trim())}</code></pre></div>` : ""}
        ${split.headersText ? `<div><div class="split-label"><span>_headers (${split.headerCount})</span><button type="button" class="btn-mini" data-copy-text="${escapeHtml(split.headersText)}">Copy</button></div><pre class="hdr-preview"><code>${escapeHtml(split.headersText.trim())}</code></pre></div>` : ""}
      </div>`;
    tomlEls.splitDrawer.querySelector("#toml-split-close")?.addEventListener("click", () => {
      tomlEls.splitDrawer.hidden = true;
    });
  });

  tomlEls.autofix?.addEventListener("click", () => {
    if (!tomlEls.output) return;
    const { fixed, changes } = autoFixNetlifyToml(tomlEls.output.value);
    tomlEls.output.value = fixed;
    renderTomlLint(fixed);
    window.CoveToast?.(changes.length ? `Auto-fixed ${changes.length} issue(s).` : "netlify.toml already clean.");
    window.CoveMascot?.setMood?.("success", {
      speech: changes.length ? `Auto-fixed ${changes.length} issue(s): ${changes[0]}` : "Config already clean.",
    });
  });

  tomlEls.fileInput?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file || !tomlEls.output) return;
    const content = await file.text();
    handleImportedTomlOrPackageJson(content, file.name);
    e.target.value = "";
    window.CoveMascot?.say?.(`Processed local file ${file.name}.`);
  });

  tomlEls.copyMd?.addEventListener("click", async () => {
    if (!tomlEls.output) return;
    const raw = tomlEls.output.value;
    const tomlReport = lintNetlifyToml(raw);
    const hdrReport = inspectHeaders(raw, "/");
    const redirReport = simulateRedirects(raw, "/api/health");
    const md = formatAuditMarkdown({
      ok: tomlReport.ok,
      toml: tomlReport,
      headers: hdrReport,
      redirects: redirReport,
      publish: { checks: [] },
    });
    await navigator.clipboard.writeText(md).catch(() => {});
    tomlEls.copyMd.textContent = "Copied ✓";
    window.CoveToast?.("Copied PR-ready Markdown audit report.");
    window.setTimeout(() => { tomlEls.copyMd.textContent = "Audit MD"; }, 1400);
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
    language: document.getElementById("redir-language"),
    role: document.getElementById("redir-role"),
    batchToggle: document.getElementById("redir-batch-toggle"),
    run: document.getElementById("redir-run"),
    convert: document.getElementById("redir-convert"),
    result: document.getElementById("redir-result"),
    ask: document.getElementById("redir-ask-cove"),
  };
  let batchMode = false;
  const BATCH_DEFAULT_PATHS = [
    "/api/users/42",
    "/shop?id=42",
    "/old-blog/hello",
    "/promo",
    "/docs/cli",
    "/dashboard/settings",
  ];

  function syncConvertLabel() {
    if (!redirEls.convert || !redirEls.rules) return;
    const isToml = /\[\[redirects\]\]/.test(redirEls.rules.value);
    redirEls.convert.textContent = isToml ? "To _redirects" : "To netlify.toml";
  }

  function runRedirectSimulation() {
    if (!redirEls.result) return;
    syncConvertLabel();
    const rawRules = redirEls.rules?.value || "";
    const simOpts = {
      staticFileExists: Boolean(redirEls.staticExists?.checked),
      country: redirEls.country?.value || "",
      language: redirEls.language?.value || "",
      role: redirEls.role?.value || "",
    };

    if (batchMode) {
      const currentInput = (redirEls.path?.value || "").trim();
      const paths = [...new Set([currentInput, ...BATCH_DEFAULT_PATHS].filter(Boolean))];
      const batch = simulateRedirectsBatch(rawRules, paths, simOpts);
      const rowsHtml = batch.rows
        .map((r) => {
          const outcome = r.loopDetected
            ? `<span class="trace-badge is-warn">LOOP</span>`
            : r.matched
              ? `<span class="trace-badge is-ok">${r.status}${r.force ? "!" : ""}</span>`
              : r.staticShadowed
                ? `<span class="trace-badge is-warn">STATIC</span>`
                : `<span class="trace-badge is-muted">MISS</span>`;
          return `<tr>
            <td><code>${escapeHtml(r.path)}</code></td>
            <td>${outcome}</td>
            <td><code>${escapeHtml(r.target || "(static lookup)")}</code></td>
            <td>${r.lineNo ? `L${r.lineNo}` : "—"}</td>
          </tr>`;
        })
        .join("");
      redirEls.result.innerHTML = `
        <div class="sim-summary is-hit">
          <p class="eyebrow">BATCH MATRIX · ${batch.matchedCount}/${batch.total} MATCHED${batch.loopCount ? ` · ${batch.loopCount} LOOP(S)` : ""}</p>
          <h3>Multi-route evaluation table</h3>
        </div>
        <div class="batch-table-wrap">
          <table class="batch-table">
            <thead><tr><th>Request</th><th>Result</th><th>Target</th><th>Line</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>`;
      return;
    }

    const reqInput = (redirEls.path?.value || "/").trim() || "/";
    const sim = simulateRedirects(rawRules, reqInput, simOpts);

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
  bindFileDrop(redirEls.rules, (content) => {
    redirEls.rules.value = content;
    runRedirectSimulation();
  });
  redirEls.staticExists?.addEventListener("change", runRedirectSimulation);
  redirEls.country?.addEventListener("change", runRedirectSimulation);
  redirEls.language?.addEventListener("change", runRedirectSimulation);
  redirEls.role?.addEventListener("change", runRedirectSimulation);
  redirEls.batchToggle?.addEventListener("click", () => {
    batchMode = !batchMode;
    redirEls.batchToggle.setAttribute("aria-pressed", String(batchMode));
    redirEls.batchToggle.classList.toggle("btn-mini-accent", batchMode);
    redirEls.batchToggle.textContent = batchMode ? "Single Trace" : "Batch Matrix";
    runRedirectSimulation();
  });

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
     Tool 3: Headers & Security Inspector + Live Edge Probe + 2026 Cache Builder
     ========================================================= */
  const hdrEls = {
    modeInspect: document.getElementById("hdr-mode-inspect"),
    modeCache: document.getElementById("hdr-mode-cache"),
    modeDns: document.getElementById("hdr-mode-dns"),
    inspectView: document.getElementById("hdr-inspect-view"),
    cacheView: document.getElementById("hdr-cache-view"),
    dnsView: document.getElementById("hdr-dns-view"),
    liveUrl: document.getElementById("hdr-live-url"),
    probeBtn: document.getElementById("hdr-probe-btn"),
    checkDiscovery: document.getElementById("hdr-check-discovery"),
    path: document.getElementById("hdr-test-path"),
    rules: document.getElementById("hdr-rules"),
    run: document.getElementById("hdr-run"),
    convert: document.getElementById("hdr-convert"),
    importStudio: document.getElementById("hdr-import-studio"),
    result: document.getElementById("hdr-result"),
    ask: document.getElementById("hdr-ask-cove"),
  };

  function setHeadersSubMode(mode) {
    const m = ["inspect", "cache", "dns"].includes(mode) ? mode : "inspect";
    if (hdrEls.inspectView) hdrEls.inspectView.hidden = m !== "inspect";
    if (hdrEls.cacheView) hdrEls.cacheView.hidden = m !== "cache";
    if (hdrEls.dnsView) hdrEls.dnsView.hidden = m !== "dns";
    hdrEls.modeInspect?.classList.toggle("is-active", m === "inspect");
    hdrEls.modeInspect?.setAttribute("aria-selected", String(m === "inspect"));
    hdrEls.modeCache?.classList.toggle("is-active", m === "cache");
    hdrEls.modeCache?.setAttribute("aria-selected", String(m === "cache"));
    hdrEls.modeDns?.classList.toggle("is-active", m === "dns");
    hdrEls.modeDns?.setAttribute("aria-selected", String(m === "dns"));
  }
  hdrEls.modeInspect?.addEventListener("click", () => setHeadersSubMode("inspect"));
  hdrEls.modeCache?.addEventListener("click", () => setHeadersSubMode("cache"));
  hdrEls.modeDns?.addEventListener("click", () => setHeadersSubMode("dns"));

  function syncHdrConvertLabel() {
    if (!hdrEls.convert || !hdrEls.rules) return;
    const isToml = /\[\[headers\]\]/.test(hdrEls.rules.value);
    hdrEls.convert.textContent = isToml ? "To _headers" : "To netlify.toml";
  }

  function renderHeaderAuditView(report, { liveMeta = null } = {}) {
    if (!hdrEls.result) return;
    const effEntries = Object.entries(report.effectiveHeaders || {});
    const headersCode = effEntries.length
      ? effEntries.map(([k, v]) => `${k}: ${v}`).join("\n")
      : "(no matching headers for this route)";

    const checksHtml = (report.checks || [])
      .map((c) => `<div class="lint-item is-${c.ok ? "ok" : c.level}"><span class="lint-badge">${c.ok ? "PASS" : c.level.toUpperCase()}</span><span><strong>${escapeHtml(c.header)}</strong> — ${escapeHtml(c.msg)}</span></div>`)
      .join("");

    const warningsHtml = (report.warnings || [])
      .map((w) => `<div class="lint-item is-warn"><span class="lint-badge">CACHE</span><span>${formatInlineCode(w)}</span></div>`)
      .join("");

    const eyebrow = liveMeta
      ? `LIVE HTTP ${liveMeta.status} · ${liveMeta.latencyMs}ms · ${liveMeta.isNetlify ? "NETLIFY EDGE CDN DETECTED" : (liveMeta.server || "PUBLIC HTTPS")}`
      : `MATCHED ${report.matchedCount} BLOCK${report.matchedCount === 1 ? "" : "S"} FOR ${report.requestPath}`;

    const edgeMeta = liveMeta
      ? `<div class="sim-meta">
           ${liveMeta.isNetlify ? `<span class="sim-pill">Netlify Edge</span>` : ""}
           ${liveMeta.requestId ? `<span>Request ID: <code>${escapeHtml(liveMeta.requestId)}</code></span>` : ""}
           ${liveMeta.cacheStatus ? `<span>Cache: <code>${escapeHtml(liveMeta.cacheStatus)}</code></span>` : ""}
         </div>`
      : "";

    const discoveryHtml = liveMeta?.discovery
      ? `<div class="discovery-pills">
           ${Object.values(liveMeta.discovery)
             .map((d) => `<span class="trace-badge ${d.ok ? "is-ok" : "is-warn"}">${escapeHtml(d.path)}: ${d.ok ? `OK (${d.status})` : (d.status || "ERR")}</span>`)
             .join("")}
         </div>`
      : "";

    hdrEls.result.innerHTML = `
      <div class="sim-summary is-hit">
        <div class="hdr-grade-row">
          <div>
            <p class="eyebrow">${escapeHtml(eyebrow)}</p>
            <h3>${liveMeta ? escapeHtml(liveMeta.url) : "Effective Response Headers"}</h3>
          </div>
          <span class="wb-score-pill ${gradeClass(report.grade)}">Grade ${escapeHtml(report.grade)} · ${report.score}/100</span>
        </div>
        ${edgeMeta}
        ${discoveryHtml}
        <pre class="hdr-preview"><code>${escapeHtml(headersCode)}</code></pre>
      </div>
      ${warningsHtml}
      <div class="wb-lint-box">${checksHtml}</div>`;
  }

  function runHeaderInspection() {
    if (!hdrEls.result) return;
    syncHdrConvertLabel();
    const reqPath = (hdrEls.path?.value || "/").trim() || "/";
    const raw = hdrEls.rules?.value || "";
    const report = inspectHeaders(raw, reqPath);
    renderHeaderAuditView(report);
  }

  async function runLiveUrlProbe(customUrl) {
    if (!hdrEls.result) return;
    const target = String(customUrl ?? hdrEls.liveUrl?.value ?? "").trim();
    if (!target) return;
    if (hdrEls.liveUrl) hdrEls.liveUrl.value = target;
    if (hdrEls.probeBtn) hdrEls.probeBtn.disabled = true;
    hdrEls.result.innerHTML = `<div class="sim-summary"><p class="eyebrow">PROBING LIVE HTTPS ENDPOINT…</p><h3><code>${escapeHtml(target)}</code></h3></div>`;
    window.CoveMascot?.setMood?.("thinking", { speech: `Probing live HTTPS headers for ${target}…` });
    try {
      const sessionId = localStorage.getItem("cove-session") || "anon";
      const res = await fetch("/api/tools/check-url", {
        method: "POST",
        headers: { "content-type": "application/json", "x-cove-session": sessionId },
        body: JSON.stringify({
          url: target,
          checkDiscovery: Boolean(hdrEls.checkDiscovery?.checked),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `Probe failed (${res.status})`);
      renderHeaderAuditView(data, {
        liveMeta: {
          url: data.url,
          status: data.status,
          latencyMs: data.latencyMs,
          isNetlify: data.isNetlify,
          server: data.netlifyEdge?.server,
          requestId: data.netlifyEdge?.requestId,
          cacheStatus: data.netlifyEdge?.cacheStatus,
          discovery: data.discovery || null,
        },
      });
      window.CoveMascot?.setMood?.("success", {
        speech: `Live probe complete: HTTP ${data.status} · Grade ${data.grade}${data.isNetlify ? " (Netlify Edge detected)" : ""}.`,
      });
    } catch (err) {
      hdrEls.result.innerHTML = `<div class="lint-item is-error"><span class="lint-badge">ERROR</span><span>${escapeHtml(err.message)}</span></div>`;
      window.CoveMascot?.setMood?.("error", { speech: err.message });
    } finally {
      if (hdrEls.probeBtn) hdrEls.probeBtn.disabled = false;
    }
  }

  document.getElementById("hdr-samples")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-hdr-path]");
    if (!btn || !hdrEls.path) return;
    hdrEls.path.value = btn.dataset.hdrPath;
    runHeaderInspection();
  });
  hdrEls.run?.addEventListener("click", runHeaderInspection);
  hdrEls.probeBtn?.addEventListener("click", () => runLiveUrlProbe());
  hdrEls.liveUrl?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      runLiveUrlProbe();
    }
  });
  hdrEls.path?.addEventListener("input", runHeaderInspection);
  hdrEls.rules?.addEventListener("input", runHeaderInspection);
  bindFileDrop(hdrEls.rules, (content) => {
    hdrEls.rules.value = content;
    runHeaderInspection();
  });
  hdrEls.convert?.addEventListener("click", () => {
    if (!hdrEls.rules) return;
    const isToml = /\[\[headers\]\]/.test(hdrEls.rules.value);
    hdrEls.rules.value = isToml
      ? convertTomlHeadersToFile(hdrEls.rules.value).trim()
      : convertHeadersToToml(hdrEls.rules.value).trim();
    runHeaderInspection();
    window.CoveToast?.(isToml ? "Converted [[headers]] TOML to _headers format." : "Converted _headers to netlify.toml [[headers]].");
  });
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

  /* Sub-view 3B: 2026 Netlify Edge Cache & Purge Builder */
  const cacheEls = {
    presets: document.getElementById("cache-presets"),
    route: document.getElementById("cache-route"),
    tags: document.getElementById("cache-tags"),
    browserAge: document.getElementById("cache-browser-age"),
    cdnAge: document.getElementById("cache-cdn-age"),
    swr: document.getElementById("cache-swr"),
    varyQuery: document.getElementById("cache-vary-query"),
    varyHeader: document.getElementById("cache-vary-header"),
    varyCountry: document.getElementById("cache-vary-country"),
    durable: document.getElementById("cache-durable"),
    privateNoStore: document.getElementById("cache-private"),
    result: document.getElementById("cache-result"),
    insertStudio: document.getElementById("cache-insert-studio"),
    copyToml: document.getElementById("cache-copy-toml"),
    copyPurge: document.getElementById("cache-copy-purge"),
  };
  let activeCachePreset = CACHE_PRESETS[0].id;
  let lastCacheBuilt = null;

  function renderCachePresets() {
    if (!cacheEls.presets) return;
    cacheEls.presets.innerHTML = CACHE_PRESETS.map(
      (p) => `<button type="button" class="chip-btn${p.id === activeCachePreset ? " is-active" : ""}" data-cache-preset="${escapeHtml(p.id)}">${escapeHtml(p.label)}</button>`,
    ).join("");
  }

  function renderCacheBuilder() {
    if (!cacheEls.result) return;
    const presetMeta = CACHE_PRESETS.find((p) => p.id === activeCachePreset);
    const built = buildNetlifyCacheHeaders({
      route: cacheEls.route?.value,
      cacheTags: cacheEls.tags?.value,
      browserMaxAge: cacheEls.browserAge?.value,
      cdnMaxAge: cacheEls.cdnAge?.value,
      swr: cacheEls.swr?.value,
      varyQuery: cacheEls.varyQuery?.value,
      varyHeader: cacheEls.varyHeader?.value,
      varyCountry: cacheEls.varyCountry?.value,
      durable: Boolean(cacheEls.durable?.checked),
      privateNoStore: Boolean(cacheEls.privateNoStore?.checked),
      immutable: Boolean(presetMeta?.immutable),
    });
    lastCacheBuilt = built;
    const hdrLines = Object.entries(built.headers).map(([k, v]) => `${k}: ${v}`).join("\n");
    const warnsHtml = built.warnings
      .map((w) => `<div class="lint-item is-warn"><span class="lint-badge">WARN</span><span>${formatInlineCode(w)}</span></div>`)
      .join("");
    const notesHtml = built.notes
      .map((n) => `<div class="lint-item is-ok"><span class="lint-badge">EDGE</span><span>${formatInlineCode(n)}</span></div>`)
      .join("");

    cacheEls.result.innerHTML = `
      <div class="sim-summary is-hit">
        <p class="eyebrow">HTTP RESPONSE HEADERS FOR ${escapeHtml(built.route)}</p>
        <pre class="hdr-preview"><code>${escapeHtml(hdrLines)}</code></pre>
      </div>
      ${warnsHtml}
      ${notesHtml}
      <div class="trace-block">
        <p class="eyebrow">NETLIFY.TOML [[HEADERS]] SNIPPET</p>
        <pre class="hdr-preview"><code>${escapeHtml(built.tomlSnippet.trim())}</code></pre>
      </div>
      <div class="trace-block">
        <p class="eyebrow">ON-DEMAND CACHE PURGE (@NETLIFY/FUNCTIONS)</p>
        <pre class="hdr-preview"><code>${escapeHtml(built.purgeCode.trim())}</code></pre>
      </div>`;
  }

  cacheEls.presets?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-cache-preset]");
    if (!btn) return;
    const preset = CACHE_PRESETS.find((p) => p.id === btn.dataset.cachePreset);
    if (!preset) return;
    activeCachePreset = preset.id;
    if (cacheEls.route) cacheEls.route.value = preset.route;
    if (cacheEls.tags) cacheEls.tags.value = preset.cacheTags;
    if (cacheEls.browserAge) cacheEls.browserAge.value = String(preset.browserMaxAge);
    if (cacheEls.cdnAge) cacheEls.cdnAge.value = String(preset.cdnMaxAge);
    if (cacheEls.swr) cacheEls.swr.value = String(preset.swr);
    if (cacheEls.varyQuery) cacheEls.varyQuery.value = preset.varyQuery;
    if (cacheEls.varyHeader) cacheEls.varyHeader.value = preset.varyHeader;
    if (cacheEls.varyCountry) cacheEls.varyCountry.value = preset.varyCountry;
    if (cacheEls.durable) cacheEls.durable.checked = Boolean(preset.durable);
    if (cacheEls.privateNoStore) cacheEls.privateNoStore.checked = Boolean(preset.privateNoStore);
    renderCachePresets();
    renderCacheBuilder();
  });

  [
    cacheEls.route, cacheEls.tags, cacheEls.browserAge, cacheEls.cdnAge, cacheEls.swr,
    cacheEls.varyQuery, cacheEls.varyHeader, cacheEls.varyCountry, cacheEls.durable, cacheEls.privateNoStore,
  ]
    .filter(Boolean)
    .forEach((el) => el.addEventListener("input", renderCacheBuilder));

  cacheEls.insertStudio?.addEventListener("click", () => {
    if (!lastCacheBuilt || !tomlEls.output) return;
    loadTomlIntoStudio(`${tomlEls.output.value.trimEnd()}\n\n${lastCacheBuilt.tomlSnippet.trim()}`);
    window.CoveToast?.("Appended Edge Cache [[headers]] block into netlify.toml Studio.");
  });
  cacheEls.copyToml?.addEventListener("click", async () => {
    if (!lastCacheBuilt) return;
    await navigator.clipboard.writeText(lastCacheBuilt.tomlSnippet).catch(() => {});
    window.CoveToast?.("Copied [[headers]] TOML snippet.");
  });
  cacheEls.copyPurge?.addEventListener("click", async () => {
    if (!lastCacheBuilt) return;
    await navigator.clipboard.writeText(lastCacheBuilt.purgeCode).catch(() => {});
    window.CoveToast?.("Copied @netlify/functions purgeCache() code.");
  });

  /* Sub-view 3C: Custom Domain DNS & Let's Encrypt CAA Inspector */
  const dnsEls = {
    domain: document.getElementById("dns-domain"),
    slug: document.getElementById("dns-slug"),
    useNs: document.getElementById("dns-use-ns"),
    checkBtn: document.getElementById("dns-check-btn"),
    samples: document.getElementById("dns-samples"),
    copyDig: document.getElementById("dns-copy-dig"),
    ask: document.getElementById("dns-ask-cove"),
    result: document.getElementById("dns-result"),
  };
  let lastDnsBlueprint = null;

  function renderDnsView(liveReport = null) {
    if (!dnsEls.result) return;
    const blueprint = liveReport?.blueprint || generateDnsBlueprint({
      domain: dnsEls.domain?.value || "example.com",
      siteSlug: dnsEls.slug?.value || "my-site",
      useNetlifyDns: Boolean(dnsEls.useNs?.checked),
    });
    lastDnsBlueprint = blueprint;

    const rowsHtml = blueprint.records
      .map((r) => `<tr><td><span class="trace-badge is-ok">${escapeHtml(r.type)}</span></td><td><code>${escapeHtml(r.host)}</code></td><td><code>${escapeHtml(r.value)}</code></td></tr>`)
      .join("");

    let liveHtml = "";
    if (liveReport) {
      const checksHtml = (liveReport.checks || [])
        .map((c) => `<div class="lint-item is-${c.ok ? "ok" : c.level}"><span class="lint-badge">${c.ok ? "PASS" : c.level.toUpperCase()}</span><span>${formatInlineCode(c.msg)}</span></div>`)
        .join("");
      const recSummary = [
        `A: ${(liveReport.records?.a || []).join(", ") || "(none)"}`,
        `AAAA: ${(liveReport.records?.aaaa || []).join(", ") || "(none)"}`,
        `CNAME: ${(liveReport.records?.cname || []).join(", ") || "(none)"}`,
        `NS: ${(liveReport.records?.ns || []).slice(0, 4).join(", ") || "(none)"}`,
      ].join("\n");
      liveHtml = `
        <div class="sim-summary is-hit">
          <div class="hdr-grade-row">
            <div>
              <p class="eyebrow">LIVE DNS AUDIT · ${liveReport.isNetlifyDomain ? "NETLIFY ROUTED" : "EXTERNAL / NOT LINKED"} · SSL CAA ${liveReport.allowsLetsEncrypt ? "OK" : "BLOCKED"}</p>
              <h3>${escapeHtml(liveReport.domain)}</h3>
            </div>
            <span class="wb-score-pill ${liveReport.ok && liveReport.isNetlifyDomain ? "is-ok" : "is-warn"}">${liveReport.isNetlifyDomain ? "Netlify Ready" : "Needs DNS"}</span>
          </div>
          <pre class="hdr-preview"><code>${escapeHtml(recSummary)}</code></pre>
        </div>
        <div class="wb-lint-box">${checksHtml}</div>`;
    }

    dnsEls.result.innerHTML = `
      ${liveHtml}
      <div class="trace-block">
        <p class="eyebrow">RECOMMENDED ${blueprint.mode === "netlify-dns" ? "NETLIFY DNS (NS1)" : "EXTERNAL DNS"} RECORDS FOR ${escapeHtml(blueprint.domain.toUpperCase())}</p>
        <div class="batch-table-wrap">
          <table class="batch-table">
            <thead><tr><th>Type</th><th>Host</th><th>Value</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
      <div class="trace-block">
        <p class="eyebrow">DIG VERIFICATION COMMANDS</p>
        <pre class="hdr-preview"><code>${escapeHtml(blueprint.digCommands.join("\n"))}</code></pre>
      </div>`;
  }

  async function runLiveDnsAudit(customDomain) {
    if (!dnsEls.result) return;
    const domain = String(customDomain ?? dnsEls.domain?.value ?? "").trim();
    if (!domain) return;
    if (dnsEls.domain) dnsEls.domain.value = domain;
    if (dnsEls.checkBtn) dnsEls.checkBtn.disabled = true;
    dnsEls.result.innerHTML = `<div class="sim-summary"><p class="eyebrow">QUERYING PUBLIC DNS &amp; CAA RECORDS…</p><h3><code>${escapeHtml(domain)}</code></h3></div>`;
    try {
      const sessionId = localStorage.getItem("cove-session") || "anon";
      const res = await fetch("/api/tools/check-dns", {
        method: "POST",
        headers: { "content-type": "application/json", "x-cove-session": sessionId },
        body: JSON.stringify({ domain, siteSlug: dnsEls.slug?.value || "" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `DNS check failed (${res.status})`);
      renderDnsView(data);
      window.CoveToast?.(`Live DNS checked for ${data.domain}.`);
    } catch (err) {
      dnsEls.result.innerHTML = `<div class="lint-item is-error"><span class="lint-badge">ERROR</span><span>${escapeHtml(err.message)}</span></div>`;
    } finally {
      if (dnsEls.checkBtn) dnsEls.checkBtn.disabled = false;
    }
  }

  dnsEls.domain?.addEventListener("input", () => renderDnsView());
  dnsEls.slug?.addEventListener("input", () => renderDnsView());
  dnsEls.useNs?.addEventListener("change", () => renderDnsView());
  dnsEls.checkBtn?.addEventListener("click", () => runLiveDnsAudit());
  dnsEls.samples?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-dns-domain]");
    if (!btn) return;
    runLiveDnsAudit(btn.dataset.dnsDomain);
  });
  dnsEls.copyDig?.addEventListener("click", async () => {
    if (!lastDnsBlueprint) return;
    await navigator.clipboard.writeText(lastDnsBlueprint.digCommands.join("\n")).catch(() => {});
    window.CoveToast?.("Copied dig DNS verification commands.");
  });
  dnsEls.ask?.addEventListener("click", () => {
    const dom = dnsEls.domain?.value || "example.com";
    window.CoveAsk?.(`Walk me through pointing custom domain \`${dom}\` to Netlify with clean HTTPS / Let's Encrypt CAA records and zero downtime.`);
  });

  /* =========================================================
     Tool 4: 100% Client-Side .env & Secrets Scanner Auditor
     ========================================================= */
  const ENV_SAMPLES = {
    leak: `# Client-exposed secret will fail Netlify Secrets Scanning & leak into JS bundles!
VITE_SITE_NAME=Cove Docs
VITE_STRIPE_SECRET_KEY=placeholder_secret_demo_value
OPENAI_API_KEY=placeholder_openai_demo
DATABASE_URL=postgres://user:pass@db.example.com:5432/app
`,
    clean: `# Clean split: public build config vs server-side Netlify Function secrets
VITE_PUBLIC_SITE_URL=https://cove-netlify-bot.netlify.app
VITE_ANALYTICS_ID=G-EXAMPLE123
STRIPE_WEBHOOK_SECRET=whsec_local_dev_placeholder
DATABASE_URL=postgres://user:pass@localhost:5432/dev
`,
    reserved: `# Avoid overriding Netlify read-only system variables
CONTEXT=production
DEPLOY_PRIME_URL=https://custom.example.com
NODE_ENV=production
NODE_ENV=staging
API_TOKEN=local_dev_token_value
`,
  };

  const envEls = {
    samples: document.getElementById("env-samples"),
    context: document.getElementById("env-context"),
    fileInput: document.getElementById("env-file-input"),
    input: document.getElementById("env-input"),
    result: document.getElementById("env-result"),
    copyCli: document.getElementById("env-copy-cli"),
    ask: document.getElementById("env-ask-cove"),
  };
  let lastEnvAudit = null;

  function runEnvAudit() {
    if (!envEls.result) return;
    const raw = envEls.input?.value || "";
    const ctx = envEls.context?.value || "production";
    const report = auditEnvFile(raw, { context: ctx });
    lastEnvAudit = report;

    const issuesHtml = report.issues.length
      ? report.issues
          .map((i) => `<div class="lint-item is-${escapeHtml(i.level)}"><span class="lint-badge">${escapeHtml(i.level.toUpperCase())}</span><span>${formatInlineCode(i.msg)}</span></div>`)
          .join("")
      : `<div class="lint-item is-ok"><span class="lint-badge">PASS</span><span>Zero client-exposure traps, duplicates, or reserved Netlify variable collisions detected.</span></div>`;

    const omitHtml = report.omitKeysHint
      ? `<div class="trace-block"><p class="eyebrow">OPTIONAL PUBLIC BUILD OMIT HINT (NETLIFY.TOML)</p><pre class="hdr-preview"><code>[build.environment]\n  ${escapeHtml(report.omitKeysHint)}</code></pre></div>`
      : "";

    const cliText = report.cliCommands.length
      ? report.cliCommands.join("\n")
      : "# Paste .env variables on the left to generate masked netlify env:set commands.";

    envEls.result.innerHTML = `
      <div class="sim-summary is-hit">
        <div class="hdr-grade-row">
          <div>
            <p class="eyebrow">LOCAL AUDIT · ${report.totalVars} VARS · ${report.secretVarsCount} SECRET-LIKE · ${report.clientVarsCount} CLIENT-PREFIXED</p>
            <h3>.env Security &amp; Netlify Compatibility</h3>
          </div>
          <span class="wb-score-pill ${gradeClass(report.grade)}">Grade ${escapeHtml(report.grade)} · ${report.score}/100</span>
        </div>
      </div>
      <div class="wb-lint-box">${issuesHtml}</div>
      ${omitHtml}
      <div class="trace-block">
        <p class="eyebrow">MASKED NETLIFY CLI IMPORT (${escapeHtml(report.context.toUpperCase())})</p>
        <pre class="hdr-preview"><code>${escapeHtml(cliText)}</code></pre>
      </div>`;
  }

  if (envEls.input && !envEls.input.value.trim()) {
    envEls.input.value = ENV_SAMPLES.leak;
  }
  envEls.samples?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-env-sample]");
    if (!btn || !envEls.input) return;
    envEls.samples.querySelectorAll(".chip-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
    envEls.input.value = ENV_SAMPLES[btn.dataset.envSample] || ENV_SAMPLES.leak;
    runEnvAudit();
  });
  envEls.context?.addEventListener("change", runEnvAudit);
  envEls.input?.addEventListener("input", runEnvAudit);
  envEls.fileInput?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file || !envEls.input) return;
    envEls.input.value = await file.text();
    runEnvAudit();
    e.target.value = "";
    window.CoveToast?.(`Audited ${file.name} locally (0 bytes sent over network).`);
  });
  bindFileDrop(envEls.input, (content) => {
    envEls.input.value = content;
    runEnvAudit();
  });
  envEls.copyCli?.addEventListener("click", async () => {
    if (!lastEnvAudit?.cliCommands?.length) return;
    await navigator.clipboard.writeText(lastEnvAudit.cliCommands.join("\n")).catch(() => {});
    envEls.copyCli.textContent = "Copied ✓";
    window.CoveToast?.("Copied masked netlify env:set commands.");
    window.setTimeout(() => { envEls.copyCli.textContent = "Copy CLI"; }, 1400);
  });
  envEls.ask?.addEventListener("click", () => {
    if (!lastEnvAudit) return;
    const keysList = lastEnvAudit.variables.map((v) => `${v.key} (${v.scope}${v.isSecretLike ? ", secret" : ""})`).join(", ");
    const findings = lastEnvAudit.issues.map((i) => `- [${i.code}] ${i.msg}`).join("\n") || "- No issues detected.";
    window.CoveAsk?.(`Review my Netlify environment variable structure (redacted — key names only, zero values):\n\nKeys: ${keysList || "(none)"}\n\nAudit findings:\n${findings}\n\nHow should I organize these across Netlify Secrets Controller and deploy contexts?`);
  });

  /* =========================================================
     Tool 4: Error Doctor (Deterministic Netlify Build & Runtime Diagnostics)
     ========================================================= */
  const diagEls = {
    input: document.getElementById("diag-input"),
    run: document.getElementById("diag-run"),
    clear: document.getElementById("diag-clear"),
    result: document.getElementById("diag-result"),
    ask: document.getElementById("diag-ask-cove"),
  };

  function runErrorDoctor(overrideText) {
    if (!diagEls.result) return;
    if (overrideText !== undefined && diagEls.input) diagEls.input.value = overrideText;
    const raw = diagEls.input?.value || "";
    const report = diagnoseNetlifyError(raw);
    if (!report.matched) {
      diagEls.result.innerHTML = `<div class="sim-summary is-miss">
        <p class="eyebrow">NO STATIC SIGNATURE MATCHED</p>
        <h3>${escapeHtml(report.summary)}</h3>
        <p>Click <strong>Ask Cove</strong> above to send this excerpt to AI chat or search Cove's 30 official docs.</p>
      </div>`;
      return;
    }
    diagEls.result.innerHTML = report.matches
      .slice(0, 4)
      .map((m) => `
        <div class="diag-card">
          <div class="diag-card-head">
            <span class="trace-badge ${m.severity === "high" ? "is-warn" : "is-ok"}">${escapeHtml(m.category)} · ${escapeHtml(m.confidence.toUpperCase())}</span>
            <a class="doc-link" href="${escapeHtml(m.docsUrl)}" target="_blank" rel="noopener noreferrer">Official docs ↗</a>
          </div>
          <h4>${escapeHtml(m.title)}</h4>
          <p class="diag-cause"><strong>Cause:</strong> ${formatInlineCode(m.cause)}</p>
          <p class="diag-fix"><strong>Fix:</strong> ${formatInlineCode(m.fixSummary)}</p>
          <div class="diag-code-wrap">
            <pre class="hdr-preview"><code>${escapeHtml(m.snippet)}</code></pre>
            <div class="diag-actions">
              <button type="button" class="btn-mini" data-copy-text="${escapeHtml(m.snippet)}">Copy Fix</button>
              ${m.snippetLang === "toml" ? `<button type="button" class="btn-mini btn-mini-fix" data-diag-load-toml="${escapeHtml(m.snippet)}">Load in Studio</button>` : ""}
            </div>
          </div>
        </div>`)
      .join("");
  }

  document.getElementById("diag-samples")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-diag-sample]");
    if (!btn) return;
    runErrorDoctor(btn.dataset.diagSample);
  });
  diagEls.run?.addEventListener("click", () => runErrorDoctor());
  diagEls.input?.addEventListener("input", () => runErrorDoctor());
  bindFileDrop(diagEls.input, (content) => {
    runErrorDoctor(content);
  });
  diagEls.clear?.addEventListener("click", () => {
    if (diagEls.input) diagEls.input.value = "";
    runErrorDoctor();
  });
  diagEls.result?.addEventListener("click", (e) => {
    const loadBtn = e.target.closest("[data-diag-load-toml]");
    if (loadBtn) {
      const existing = tomlEls.output?.value || "";
      const snippet = loadBtn.dataset.diagLoadToml || "";
      loadTomlIntoStudio(`${existing.trimEnd()}\n\n${snippet}`);
    }
  });
  diagEls.ask?.addEventListener("click", () => {
    const raw = diagEls.input?.value || "";
    window.CoveAsk?.(`Diagnose this Netlify error and walk me through the exact fix:\n\n\`\`\`text\n${raw.trim().slice(0, 2000)}\n\`\`\``);
  });

  /* =========================================================
     Tool 5: 2026 Netlify Platform Code Scaffolder
     ========================================================= */
  const scafEls = {
    templates: document.getElementById("scaffold-templates"),
    name: document.getElementById("scaf-name"),
    route: document.getElementById("scaf-route"),
    langs: document.getElementById("scaf-langs"),
    meta: document.getElementById("scaf-meta"),
    cronBox: document.getElementById("scaf-cron-box"),
    filename: document.getElementById("scaf-filename"),
    code: document.getElementById("scaf-code"),
    install: document.getElementById("scaf-install"),
    copy: document.getElementById("scaf-copy"),
    download: document.getElementById("scaf-download"),
    ask: document.getElementById("scaf-ask-cove"),
  };
  let activeScaffoldId = SCAFFOLD_TEMPLATES[0].id;
  let activeScaffoldLang = "js";
  let lastScaffold = null;

  function renderScaffoldButtons() {
    if (!scafEls.templates) return;
    scafEls.templates.innerHTML = SCAFFOLD_TEMPLATES.map(
      (t) => `<button type="button" class="chip-btn${t.id === activeScaffoldId ? " is-active" : ""}" data-scaf-id="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>`,
    ).join("");
  }

  function renderScaffoldOutput() {
    const built = generateScaffold(activeScaffoldId, {
      name: scafEls.name?.value,
      route: scafEls.route?.value,
      lang: activeScaffoldLang,
    });
    lastScaffold = built;
    if (scafEls.filename) scafEls.filename.textContent = built.filename;
    if (scafEls.code) scafEls.code.textContent = built.code;
    if (scafEls.meta) {
      scafEls.meta.innerHTML = `
        <span class="wb-score-pill is-ok">${escapeHtml(built.category)}</span>
        <span class="wb-score-meta">${escapeHtml(built.desc)} <a href="${escapeHtml(built.docsUrl)}" target="_blank" rel="noopener noreferrer">Docs ↗</a></span>`;
    }
    if (scafEls.cronBox) {
      if (activeScaffoldId === "scheduled-fn") {
        const cron = explainCronSchedule(scafEls.route?.value || "0 */6 * * *");
        scafEls.cronBox.hidden = false;
        if (!cron.ok) {
          scafEls.cronBox.innerHTML = `<div class="lint-item is-error"><span class="lint-badge">CRON</span><span>${escapeHtml(cron.error)}</span></div>`;
        } else {
          const runsHtml = cron.nextRuns.map((ts) => `<div class="ctx-row"><code>UTC</code><span class="ctx-val">${escapeHtml(ts)}</span><span class="ctx-src">next</span></div>`).join("");
          const warnHtml = cron.warnings.map((w) => `<div class="ctx-warn">${escapeHtml(w)}</div>`).join("");
          scafEls.cronBox.innerHTML = `
            <div class="wb-context-head"><span class="wb-label">UTC Cron Schedule Preview</span><span class="wb-score-pill is-ok">${escapeHtml(cron.description)}</span></div>
            <div class="ctx-rows">${runsHtml}</div>
            ${warnHtml}`;
        }
      } else {
        scafEls.cronBox.hidden = true;
      }
    }
    if (scafEls.install) {
      if (built.install) {
        scafEls.install.hidden = false;
        scafEls.install.innerHTML = `<span>Setup command:</span><code>${escapeHtml(built.install)}</code>`;
      } else {
        scafEls.install.hidden = true;
      }
    }
  }

  scafEls.templates?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-scaf-id]");
    if (!btn) return;
    activeScaffoldId = btn.dataset.scafId;
    const tpl = SCAFFOLD_TEMPLATES.find((t) => t.id === activeScaffoldId);
    if (tpl) {
      if (scafEls.name) scafEls.name.value = tpl.defaultName;
      if (scafEls.route) scafEls.route.value = tpl.defaultRoute;
    }
    renderScaffoldButtons();
    renderScaffoldOutput();
  });

  scafEls.langs?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-scaf-lang]");
    if (!btn) return;
    activeScaffoldLang = btn.dataset.scafLang === "ts" ? "ts" : "js";
    scafEls.langs.querySelectorAll(".chip-btn").forEach((b) => b.classList.toggle("is-active", b === btn));
    renderScaffoldOutput();
  });

  scafEls.name?.addEventListener("input", renderScaffoldOutput);
  scafEls.route?.addEventListener("input", renderScaffoldOutput);

  scafEls.copy?.addEventListener("click", async () => {
    if (!lastScaffold) return;
    await navigator.clipboard.writeText(lastScaffold.code).catch(() => {});
    scafEls.copy.textContent = "Copied ✓";
    window.CoveToast?.(`Copied ${lastScaffold.filename}`);
    window.CoveMascot?.playTone?.("success");
    window.setTimeout(() => { scafEls.copy.textContent = "Copy"; }, 1400);
  });

  scafEls.download?.addEventListener("click", () => {
    if (!lastScaffold) return;
    const baseName = lastScaffold.filename.split("/").pop() || "netlify-fn.mjs";
    const blob = new Blob([lastScaffold.code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = baseName;
    a.click();
    URL.revokeObjectURL(url);
    window.CoveToast?.(`Downloaded ${baseName}`);
  });

  scafEls.ask?.addEventListener("click", () => {
    if (!lastScaffold) return;
    window.CoveAsk?.(`Explain this ${lastScaffold.label} scaffold (${lastScaffold.filename}) and how to test it locally with netlify dev:\n\n\`\`\`${lastScaffold.lang}\n${lastScaffold.code.trim()}\n\`\`\``);
  });

  /* =========================================================
     Tool 6: Expanded Netlify CLI & 2026 Platform Forge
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
    agents: {
      base: "netlify agents:create",
      desc: "Starts a remote Netlify Agent Runner task on Netlify infrastructure and returns an inline Deploy Preview.",
      params: [
        { id: "prompt", label: "Agent task prompt", value: "Add security headers and fix broken redirects", format: (v) => (v ? `--prompt "${v}"` : "") },
      ],
      flags: [
        { id: "debug", flag: "--debug", label: "Print debugging information", on: false },
      ],
    },
    database: {
      base: "netlify database",
      desc: "Provisions and manages Netlify Database (managed Postgres with Deploy Preview branching and migrations).",
      params: [
        { id: "subcmd", label: "Subcommand (init | status | migrations apply | connect)", value: "init", format: (v) => v || "init" },
      ],
      flags: [],
    },
    create: {
      base: "netlify create",
      desc: "Scaffolds and deploys a new Netlify project using a remote coding agent (claude, codex, or gemini).",
      params: [
        { id: "prompt", label: "Project description", value: "Docs site with Netlify Blobs search", format: (v) => (v ? `"${v}"` : "") },
        { id: "agent", label: "Agent (claude | codex | gemini)", value: "gemini", format: (v) => (v ? `--agent ${v}` : "") },
      ],
      flags: [
        { id: "json", flag: "--json", label: "Emit JSON output", on: false },
        { id: "no-wait", flag: "--no-wait", label: "Return immediately without polling", on: false },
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
    mcp: {
      base: "mcp",
      desc: "Install official Netlify Agent Skills and configure both @netlify/mcp and Cove's local stdio MCP server.",
      params: [],
      flags: [
        { id: "skills", flag: "skills", label: "Include npx skills add netlify/context-and-tools", on: true },
        { id: "remote", flag: "remote", label: "Include Claude Code remote HTTP MCP (https://mcp.netlify.com/mcp)", on: true },
        { id: "cove-mcp", flag: "cove-mcp", label: "Include Cove local deterministic tools MCP server", on: true },
      ],
      customBuild(spec) {
        const lines = [];
        if (spec.flags.find((f) => f.id === "skills")?.on) {
          lines.push("npx skills add netlify/context-and-tools --skill '*' --yes");
        }
        if (spec.flags.find((f) => f.id === "remote")?.on) {
          lines.push("claude mcp add --transport http netlify https://mcp.netlify.com/mcp");
        }
        if (spec.flags.find((f) => f.id === "cove-mcp")?.on) {
          lines.push("node scripts/cove-mcp-server.mjs");
        }
        return lines.join("\n") || "npx -y @netlify/mcp";
      },
    },
    imagecdn: {
      base: "/.netlify/images",
      desc: "Generates an on-demand Netlify Image CDN URL with automatic format negotiation and atomic deploy invalidation.",
      params: [
        { id: "url", label: "Source image path or URL", value: "/assets/cove-stone-idle.webp" },
        { id: "w", label: "Width (px)", value: "800" },
        { id: "fit", label: "Fit (cover | contain | fill)", value: "cover" },
        { id: "fm", label: "Format (avif | webp | jpg | png)", value: "avif" },
        { id: "q", label: "Quality (1–100)", value: "82" },
      ],
      flags: [],
      customBuild(spec) {
        const get = (id) => spec.params.find((p) => p.id === id)?.value?.trim() || "";
        return buildImageCdnUrl({ url: get("url"), w: get("w"), fit: get("fit"), fm: get("fm"), q: get("q") });
      },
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
    let cmd;
    if (typeof spec.customBuild === "function") {
      cmd = spec.customBuild(spec);
    } else {
      const paramParts = (spec.params || [])
        .map((p) => p.format(String(p.value || "").trim()))
        .filter(Boolean);
      const activeFlags = spec.flags
        .filter((f) => f.on)
        .filter((f) => !(activeCli === "dev" && f.id === "live" && paramParts.some((p) => p.startsWith("--live="))))
        .map((f) => f.flag);
      cmd = [spec.base, ...paramParts, ...activeFlags].join(" ");
    }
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
  renderCachePresets();
  renderCacheBuilder();
  renderDnsView();
  runEnvAudit();
  runErrorDoctor();
  renderScaffoldButtons();
  renderScaffoldOutput();
  renderCliControls();

  function loadSiteBuildSettings(site) {
    openTool("toml");
    if (tomlEls.publish && site?.build?.publish) tomlEls.publish.value = site.build.publish;
    if (tomlEls.command && site?.build?.command) tomlEls.command.value = site.build.command;
    if (tomlEls.functions && site?.build?.functionsDir) tomlEls.functions.value = site.build.functionsDir;
    generateTomlFromForm();
    wbRoot.scrollIntoView({ behavior: "smooth", block: "start" });
    window.CoveMascot?.say?.(`Loaded build settings from linked site "${site?.name || "site"}" into netlify.toml Studio.`);
  }

  function probeHeadersUrl(url) {
    openTool("headers");
    setHeadersSubMode("inspect");
    wbRoot.scrollIntoView({ behavior: "smooth", block: "start" });
    runLiveUrlProbe(url);
  }

  function checkDomainDns(domain, slug = "") {
    openTool("headers");
    setHeadersSubMode("dns");
    if (dnsEls.slug && slug) dnsEls.slug.value = slug;
    wbRoot.scrollIntoView({ behavior: "smooth", block: "start" });
    runLiveDnsAudit(domain);
  }

  function diagnoseInWorkbench(logText) {
    openTool("diagnose");
    runErrorDoctor(logText);
    wbRoot.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  window.CoveWorkbench = {
    openTool,
    loadTomlIntoStudio,
    loadRedirectsIntoSimulator,
    loadSiteBuildSettings,
    probeHeadersUrl,
    checkDomainDns,
    diagnoseInWorkbench,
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
      const snippetHtml = escapeHtml(item.snippet).replace(/`([^`]+)`/g, "<code>$1</code>");
      return `<article class="doc-card">
        <div class="doc-card-head">
          <span class="doc-badge ${isClaim ? "is-claim" : "is-source"}">${badge}</span>
          <a class="doc-link" href="${escapeHtml(item.url || "/netlify-ai.md")}"${linkAttrs}>${external ? "Open source ↗" : "View in /netlify-ai.md"}</a>
        </div>
        <h4>${escapeHtml(item.title)}</h4>
        <p>${snippetHtml}</p>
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
    ["api", "mcp", "cli", "slash"].forEach((id) => {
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
