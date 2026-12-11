# Community Netlify AI Guide

> Fan-made, community-maintained companion to [netlify.ai](https://netlify.ai).
> This is not an official Netlify document and is not affiliated with Netlify.
> Only claims that were checked against official pages or a read-only CLI test are listed below.

- Guide version: `0.3.0`
- Last verified: 2026-12-11T05:27:18.574Z
- CLI under test: `netlify-cli/27.20.0 linux-x64 node-v26.8.2`
- Official sources fetched: 30 of 30
- Official fetch time: 2026-12-11T05:27:03.825Z

## How this file is updated

Cove refreshes official sources (netlify.ai, docs.netlify.com/llms.txt, and key docs pages), asks its model to propose updates, then **runs the tests itself**. The model cannot write this file directly. Unsafe or unverified proposals are dropped.

Allowed tests are only:

- `netlify --version`
- `netlify --help`
- `netlify <command> --help`

## Changelog

- `0.3.0` (2026-12-11T05:27:18.572Z): Verified 14 claims against CLI 27.20.0 and 30 official sources.
- `0.2.0` (2026-12-10T06:12:56.497Z): Verified 14 claims against CLI 27.20.0 and 23 official sources.
- `0.1.0` (2026-11-22T14:43:55.558Z): Verified 14 claims against CLI 27.20.0 and 14 official sources.

## Verified claims

### cli-version

The Netlify CLI reports a version in the form netlify-cli/<version>. Official agent docs (netlify.ai) ask agents to install netlify-cli@latest and to upgrade if the installed CLI is older than 27.20.0.

- Test: `netlify --version`
- Result: pass
- Excerpt: `netlify-cli/27.20.0 linux-x64 node-v26.8.2`

### cli-help

`netlify --help` lists the CLI commands available in the installed version.

- Test: `netlify --help`
- Result: pass
- Excerpt: `ials: netlify login --request <msg> Exit codes: 0 ok, 1 error, 2 usage, 4 needs-input → For more h`

### dev-help-live

`netlify dev --live` starts a public live session. The flag accepts an optional subdomain to generate a custom URL, and the session is a tunnel from the local dev server (a .netlify.live link) rather than a production deploy.

- Test: `netlify dev --help`
- Result: pass
- Excerpt: `ons] OPTIONS -c ,--command <command> command to run --context <context>`

### login-help

`netlify login --request` is the agent-friendly login path: it prints a login URL instead of waiting on a local browser window. Official agent docs recommend it over plain `netlify login`.

- Test: `netlify login --help`
- Result: pass
- Excerpt: `options] OPTIONS --debug Print debugging information --auth <token> Ne`

### deploy-help

`netlify deploy` publishes a draft by default. A production publish uses `--prod`. Deploying from a folder that is not linked can create a new project, so the folder should be linked first.

- Test: `netlify deploy --help`
- Result: pass
- Excerpt: `options] OPTIONS --alias <name> Specifies the alias for deployment, the string`

### status-help

`netlify status` reports the logged-in account and whether the current folder is linked to a Netlify project. `--json` is available for machine-readable output.

- Test: `netlify status --help`
- Result: pass
- Excerpt: `options] OPTIONS --debug Print debugging information --auth <token> Netlify auth`

### init-help

`netlify init` can configure continuous deployment and, unless skipped, set up Netlify skills and the Netlify MCP server for AI coding agents. `--skip-agent-setup` and `--skip-mcp-setup` turn those steps off.

- Test: `netlify init --help`
- Result: pass
- Excerpt: `options] OPTIONS --filter <app> For monorepos, specify the name of the`

### sites-create-help

`netlify sites:create` creates a new Netlify project. `--name` and `--account-slug` can be passed so the command does not need an interactive prompt.

- Test: `netlify sites:create --help`
- Result: pass
- Excerpt: `ons] OPTIONS -a, --account-slug <slug> account slug to create the project under --disable-l`

### agents-help

`netlify agents` manages remote Netlify Agent Runner tasks on Netlify infrastructure (`agents:create`, `agents:list`, `agents:show`, `agents:stop`).

- Test: `netlify agents --help`
- Result: pass
- Excerpt: `options] OPTIONS --debug Print debugging information --auth <token> Netlify auth`

### database-help

`netlify database` (alias `netlify db`) provisions and manages integrated Postgres databases and migrations (`database init`, `database connect`, `database migrations`, `database reset`).

- Test: `netlify database --help`
- Result: pass
- Excerpt: `command] OPTIONS --debug Print debugging information --auth <token> Ne`

### create-help

`netlify create <prompt>` scaffolds a new Netlify project using a remote AI agent (`--agent`, `--model`, `--name`, `--git`, `--json`).

- Test: `netlify create --help`
- Result: pass
- Excerpt: `eate OPTIONS -a, --account-slug <slug> account slug to create the project under --agent <ag`

### claim-help

`netlify claim --site <siteId> --token <token>` claims an anonymously deployed site and links it to your Netlify account.

- Test: `netlify claim --help`
- Result: pass
- Excerpt: `options] OPTIONS --debug Print debugging information --auth <token> Ne`

### serve-help

`netlify serve` builds the project for production and serves it locally without file-watching, mirroring production behavior.

- Test: `netlify serve --help`
- Result: pass
- Excerpt: `options] OPTIONS --context <context> Specify a deploy context for environment`

### logs-help

`netlify logs` streams or views project logs (functions, edge functions, and deploy activity) from the terminal.

- Test: `netlify logs --help`
- Result: pass
- Excerpt: `ons] OPTIONS -d, --deploy-id <deploy-id> Show logs for a specific deploy by ID,`

## Source-backed notes

These notes are taken from official pages that were fetched successfully. They were not independently CLI-tested.

- Official agent setup lives at https://netlify.ai and lists a stepwise flow: install the CLI (upgrade if older than 27.20.0), log in with `netlify login --request`, run `netlify init` for skills and MCP, then link or create a project and deploy only after the folder is linked. — source: https://netlify.ai
- Netlify Server is a long-running Node.js backend declared at `netlify/server/index.ts` (or .js/.mjs/.mts). It can hold WebSockets and SSE connections. Locally it runs with Netlify CLI 27.17.0 or later via `netlify dev`. This is separate from Preview Servers and from `netlify dev --live`. — source: https://docs.netlify.com/build/server/get-started/
- Preview Servers run `netlify dev` in a Netlify-managed container. They need a linked site, a git branch, and authenticated collaborators. The URL looks like `https://devserver-BRANCH--SITE.netlify.app`. They are not a public unauthenticated share link, and they auto-shutoff after 30 minutes of inactivity. — source: https://docs.netlify.com/manage/preview-servers/overview/
- Netlify AI Gateway automatically injects provider credentials and custom base URLs (`OPENAI_API_KEY`/`OPENAI_BASE_URL`, `ANTHROPIC_API_KEY`/`ANTHROPIC_BASE_URL`, `GEMINI_API_KEY`/`GOOGLE_GEMINI_BASE_URL`, `OPENROUTER_API_KEY`/`OPENROUTER_BASE_URL`, plus `NETLIFY_AI_GATEWAY_KEY`/`NETLIFY_AI_GATEWAY_URL`) into deployed compute contexts once a credit-based site has at least one production deploy. — source: https://docs.netlify.com/build/ai-gateway/overview/
- Netlify Agent Runners execute cloud coding agents (Claude Code, OpenAI Codex, Google Antigravity, Meta Muse, OpenCode) connected to your repo, deploy previews, and Connectors (Linear, Notion, Stripe, Snowflake). Trigger from the dashboard or `netlify agents:create`. — source: https://docs.netlify.com/build/build-with-ai/agent-runners/overview/
- Official Netlify agent tooling includes Netlify Skills (`npx skills add netlify/context-and-tools --skill '*' --yes`) and the Netlify MCP Server (`npx -y @netlify/mcp` locally or remote HTTP at `https://mcp.netlify.com/mcp`). — source: https://docs.netlify.com/build/build-with-ai/agent-setup-guides/agent-setup-overview/
- Netlify Database (`@netlify/database`, `netlify database init`) provides managed Postgres with isolated per-branch database branching for Deploy Previews and platform-managed migrations. — source: https://docs.netlify.com/build/data-and-storage/netlify-database/
- Netlify Async Workloads provide durable, event-driven multi-step background functions with automatic retries, scheduling, and priority queues. — source: https://docs.netlify.com/build/async-workloads/overview/
- Netlify Image CDN transforms relative or allowed remote images on demand at `/.netlify/images?url=...&w=...&h=...&fit=...&fm=...&q=...` with automatic AVIF/WebP negotiation and atomic deploy cache invalidation. — source: https://docs.netlify.com/build/image-cdn/overview/

## Official sources in the latest fetch

- Netlify setup for AI agents: https://netlify.ai — ok
- Netlify docs index for LLMs: https://docs.netlify.com/llms.txt — ok
- Netlify AI Gateway overview: https://docs.netlify.com/build/ai-gateway/overview.md — ok
- Agent Runners & Connectors: https://docs.netlify.com/build/build-with-ai/agent-runners/overview.md — ok
- Agent Setup, Skills & MCP Server: https://docs.netlify.com/build/build-with-ai/agent-setup-guides/agent-setup-overview.md — ok
- Netlify Server overview: https://docs.netlify.com/build/server.md — ok
- Get started with Netlify Server: https://docs.netlify.com/build/server/get-started.md — ok
- Netlify Server local development: https://docs.netlify.com/build/server/local-development.md — ok
- Netlify Functions overview: https://docs.netlify.com/build/functions/overview.md — ok
- Get started with Functions: https://docs.netlify.com/build/functions/get-started.md — ok
- Edge Functions overview: https://docs.netlify.com/build/edge-functions/overview.md — ok
- Async Workloads overview: https://docs.netlify.com/build/async-workloads/overview.md — ok
- Netlify Database (Postgres): https://docs.netlify.com/build/data-and-storage/netlify-database/index.md — ok
- Netlify Database getting started: https://docs.netlify.com/build/data-and-storage/netlify-database/getting-started.md — ok
- Netlify Blobs: https://docs.netlify.com/build/data-and-storage/netlify-blobs.md — ok
- Netlify Image CDN: https://docs.netlify.com/build/image-cdn/overview.md — ok
- Caching & Cache-Control overview: https://docs.netlify.com/build/caching/caching-overview.md — ok
- Netlify Cache API: https://docs.netlify.com/build/caching/cache-api.md — ok
- Netlify Forms setup: https://docs.netlify.com/manage/forms/setup.md — ok
- Redirects & Rewrites: https://docs.netlify.com/manage/routing/redirects/overview.md — ok
- File-based configuration (netlify.toml): https://docs.netlify.com/build/configure-builds/file-based-configuration.md — ok
- Environment Variables overview: https://docs.netlify.com/build/environment-variables/overview.md — ok
- Secrets Controller & Scanning: https://docs.netlify.com/build/environment-variables/secrets-controller.md — ok
- Netlify Build Plugins: https://docs.netlify.com/extend/develop-and-share/develop-build-plugins.md — ok
- Custom Domains & DNS: https://docs.netlify.com/manage/domains/domains-fundamentals/understand-domains.md — ok
- HTTPS & SSL Certificates: https://docs.netlify.com/manage/domains/secure-domains-with-https/https-ssl.md — ok
- DNS & HTTPS Troubleshooting: https://docs.netlify.com/manage/domains/troubleshooting-tips.md — ok
- Get started with the CLI: https://docs.netlify.com/api-and-cli-guides/cli-guides/get-started-with-cli.md — ok
- Preview Servers: https://docs.netlify.com/manage/preview-servers/overview.md — ok
- netlify dev command (CLI docs): https://github.com/netlify/cli/blob/main/docs/commands/dev.md — ok

