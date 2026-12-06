<p align="center">
  <img src="docs/assets/amnesia-banner.png" alt="amnesia — Self-Hosted Knowledge, Learning & AI Workspace" width="100%" />
</p>

<h1 align="center">amnesia</h1>

<p align="center">
  <strong>Self-Hosted Obsidian-Compatible Knowledge, Learning &amp; AI Workspace</strong> <em>(v2.38)</em>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022.13-339933?logo=node.js&logoColor=white" alt="Node.js >= 22.13"></a>
  <a href="tsconfig.base.json"><img src="https://img.shields.io/badge/TypeScript-Monorepo-3178C6?logo=typescript&logoColor=white" alt="TypeScript"></a>
  <a href="docker/docker-compose.yml"><img src="https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white" alt="Docker Compose"></a>
  <a href="apps/native"><img src="https://img.shields.io/badge/Clients-Web%20%7C%20PWA%20%7C%20Tauri%202-FFC131?logo=tauri&logoColor=black" alt="Web | PWA | Tauri 2"></a>
</p>

---

**amnesia** *(formerly Vault Server)* is a self-hosted, real-time collaborative Markdown workspace, spaced-repetition learning platform, and multi-provider AI hub built around plain Obsidian-compatible vault folders. Your notes stay standard `.md` files on disk—simultaneously editable from desktop browsers, mobile/iOS PWA (with full notch safe-area support), [Tauri 2](apps/native) apps, or Obsidian Desktop over SMB/NFS.

> Full bilingual UI support (**English** & **Deutsch**) across web, mobile, and modules.

---

## Feature Overview

- **Obsidian-Compatible `.md` Vaults & Live CRDT Sync** — Plain folders under `/data/vaults/<id>` with `.vault/` & `.obsidian/` support, external file-watcher sync, Yjs/Hocuspocus live cursors, wikilinks, backlinks, Discord/Teams-style `:emoji:` autocomplete & direct `:shortcode:` replacement, password-protected notes/folders, and per-vault/start-page full settings editing.
- **Global Vault Graph (`Shift + ⌘ + G` / `Shift + Ctrl + G`) & Per-Vault Graph** — Open the interactive global multi-vault graph from anywhere in amnesia via shortcut or the top-bar Orbit button (adapting visually to your active theme as a 3D galaxy, Knowledge Tree, Honeycomb, or floating Glass Bubbles), alongside a per-vault `Graph` tab with Local/Global modes, Obsidian filters, color groups, Timelapse playback, and physics controls.
- **Bases (`.base` Database Views)** — Query note frontmatter and tags across **Table**, **Cards**, **List**, **Kanban**, and **Map** (`MapLibre GL`) views with formulas, filter builders, summaries, inline cell editing, and CSV/Markdown/HTML/PDF export.
- **Six Visual Themes, Spaces & Start Widgets** — Expressive **Space**, **Honey**, **Leaf**, **Frutiger Aero**, **Channels**, and **Classic** themes in light & dark modes, customizable accent colors, multi-tab **Spaces**, Spotlight command search (`⌘K` / `Ctrl+K`), quick vault creation directly from any group `…` menu, and configurable Start Page widgets.
- **Ask AI, Personal Subscriptions & Quotas** — Bring server-wide or admin-enabled personal subscriptions (**Claude**, **Google Gemini / Antigravity**, **ChatGPT / OpenAI**) and API keys (**Anthropic**, **Gemini**, **Ollama**, or any **OpenAI-compatible** endpoint) side by side with live quota/rate-limit bars, usage tracking, web search, memory, autonomous `/goal` loops, sandboxed Skills, MCP tools, interactive `vault-ui` mini-apps, and low-latency Live Voice.
- **Learn Module (`#/learn`)** — Turn Markdown vaults into structured courses with prerequisite graphs on the interactive **Course Map (`#/learn/map`)**, active quizzes, sandboxed code exercises, Leitner spaced-repetition flashcards (`#/learn/practice`), daily streaks, goals, and XP tracking.
- **Sandboxed Module System (v2.37+)** — Extend amnesia safely with signed `.zip` plugins running inside opaque sandboxed iframes (`sandbox="allow-scripts"`, strict CSP) paired with isolated `module-runner` container backends, host-allowlisted SSRF proxy (`net:<host>`), granular write permissions, ed25519 signature trust, Start Widgets, and Spotlight commands.

---

## Vaults, Live Markdown Editor & Bases

amnesia keeps every note as plain Markdown on disk while giving teams and devices a responsive collaborative editor powered by **CodeMirror 6** and **Yjs CRDTs**.

- **Obsidian Parity & Writing Flow**: Wikilinks (`[[Note]]`, embeds `![[...]]`), backlinks & unlinked mentions, YAML properties panel with smart tag suggestions, callouts, math (`KaTeX`), diagrams (`Mermaid`), interactive checkboxes, outline sidebar, and Discord/Teams-style `:emoji:` suggestions plus instant `:joy:` → 😂 replacement (undoable with `⌘Z`).
- **Start Page Management & Security**: Create vaults directly inside any group from its `…` menu, open full vault settings via right-click → **Edit vault …**, configure per-vault permissions, share links/codes, password locks (`protections`), immutable audit logs, and external Obsidian Desktop concurrent-edit sync.
- **Rich Exports**: Export notes, folders, or Bases cleanly as **PDF**, standalone **HTML**, **Markdown**, or **CSV**.

![Vault Editor, Properties & Backlinks](docs/assets/screenshots/vault-editor.png)

### Global Vault Graph (`Shift + ⌘ + G` / `Shift + Ctrl + G`)

Press **`Shift + ⌘ + G`** (`Shift + Ctrl + G` on Linux/Windows) or click the **Orbit** icon in the top bar from anywhere inside amnesia to launch the **Global Vault Graph** across every vault, folder, note, and optional course in your workspace:

- **Instant Cross-Vault Navigation**: Fly, pan, and zoom through your entire knowledge universe centered on `amnesia`, click any vault hub, folder, or note node to jump straight into it, toggle **Show courses** to include learning vaults, and pause/resume ambient motion with `Space`.
- **Live Updates**: Background polling gently morphs the graph into place whenever vaults or notes change without closing your view.

![Global Vault Graph — Space 3D Galaxy (Shift+Cmd+G)](docs/assets/screenshots/vault-graph-space.png)

Depending on your active theme, the Global Vault Graph transforms its entire visual metaphor automatically:

| Leaf — Living Knowledge Tree | Honey — Connected Honeycomb | Frutiger Aero — Glass Bubbles |
| :---: | :---: | :---: |
| ![Global Vault Graph in Leaf Theme (Knowledge Tree)](docs/assets/screenshots/vault-graph-leaf.png) | ![Global Vault Graph in Honey Theme (Honeycomb)](docs/assets/screenshots/vault-graph-honey.png) | ![Global Vault Graph in Frutiger Aero Theme (Glass Bubbles)](docs/assets/screenshots/vault-graph-aero.png) |

#### Per-Vault Interactive Graph (`Graph` Tab)

Inside any individual vault, open the **`Graph`** tab to explore wikilink and tag neighborhoods in depth—toggle between **Global** vault overview and **Local** depth (1–3 hops), filter with `path:`, `file:`, `tag:#`, or `-` exclusions, color nodes by folder, tag, or custom rules, isolate clusters via legend chips, replay note creation chronologically with **Timelapse**, tune force-directed physics, and export high-res PNG snapshots.

![Per-Vault Interactive Graph View](docs/assets/screenshots/vault-graph.png)

### Bases (`.base` Views)

Turn any collection of notes into live structured views without migrating files out of Markdown. Configure `.base` views visually or in YAML with **Table**, **Cards**, **List**, **Kanban**, and interactive **Map** (`MapLibre GL`) layouts, computed formulas, custom sort orders, and grouped summaries.

![Bases Table View](docs/assets/screenshots/bases-view.png)

---

## Multi-Theme Engine, Spaces & Start Widgets

Customize amnesia's look and spatial organization across six built-in themes and light/dark modes:

- **Space** *(Dark/Light)* — Clean minimal workspace with deep violet accents and 3D starfield/galaxy styling.
- **Honey** *(Light/Dark)* — Warm honeycomb canvas, golden accents, hexagonal pattern, and connected hex graph.
- **Leaf** *(Dark/Light)* — Botanical emerald surfaces with delicate leaf-vein textures and a living Knowledge Tree graph.
- **Frutiger Aero** *(Light/Dark)* — Sky-to-meadow gradients, frosted translucent glass cards, gloss pills, and floating aqua orbs.
- **Channels** *(Light/Dark)* — Console-inspired 4×3 (2×4 mobile) channel grid with scanline-striped 16:9 vault tiles, empty grooves, `+` slot, and curved bottom clock/notification dock.
- **Classic** — Minimalist Obsidian-inspired monochrome palette with optional custom accent hues across all themes.
- **Spaces & Start Widgets**: Pin curated vaults and tools to separate **Spaces** in the top bar. The default start screen opens with a clean **Greeting** framed by **32 px Wide Spacers**, ready to customize with Learning stats, Quick Vaults, Recent Notes, Clock, Weather, or module-contributed Start Widgets.

| Space (Dark) — Default Start Page | Honey (Light) |
| :---: | :---: |
| ![Space Dark Theme](docs/assets/screenshots/home-space-dark.png) | ![Honey Light Theme](docs/assets/screenshots/theme-honey-light.png) |

| Leaf (Dark) | Frutiger Aero (Light) |
| :---: | :---: |
| ![Leaf Theme](docs/assets/screenshots/theme-leaf-tree.png) | ![Frutiger Aero Theme](docs/assets/screenshots/theme-aero.png) |

<p align="center">
  <img src="docs/assets/screenshots/theme-channels.png" alt="Channels Theme Console Grid & Dock" width="78%" />
  <br />
  <em><strong>Channels</strong> theme: paged 4×3 console channel grid with 16:9 striped tiles, empty grooves, <code>+</code> slot, and curved bottom dock</em>
</p>

---

## Ask AI, Personal Subscriptions & Live Voice

Ask AI unifies API keys, local inference servers, and supported personal subscriptions inside one privacy-conscious workspace—complete with side-by-side comparison mode, mid-thread model switching, and `:emoji:` suggestions in the chat composer.

- **Supported Providers**:
  - **Claude** — Anthropic API keys and personal Claude Code subscriptions.
  - **Gemini** — Google Gemini API keys and personal Antigravity (Google AI Pro / Ultra) subscriptions.
  - **ChatGPT / OpenAI** — OpenAI API keys and ChatGPT Sign-In-With-ChatGPT subscriptions.
  - **Local & Custom** — Ollama, `llama.cpp`, vLLM, LM Studio, or any OpenAI-compatible server.
- **Per-User AI Connections & Quota Visibility**: Administrators can grant the **`ai.connections`** capability per user or group so individuals can connect their **own private** Claude, Gemini, or ChatGPT subscriptions or Anthropic / Gemini / OpenAI-compatible API keys under **Settings → Ask AI → Connections & Quota**—strictly isolated per owner (`owner_id`) with SSRF protection on custom URLs. Both Administration and user settings show **live 5-hour / 7-day plan bars**, HTTP rate-limit remaining/reset indicators, and per-connection request/token counts (Today / 7d / 30d).
- **Agentic Capabilities & Privacy Controls**:
  - **Vault Context & RAG**: Attach notes, folders, or full vaults while enforcing per-note/folder password protections (`protections`).
  - **Tools, Skills & Isolated Sandbox**: Run self-hosted web search (SearXNG), execute **Python / Bash** scripts inside a `network_mode: none` read-only container, connect **MCP servers** (stdio / HTTP), and render interactive HTML **`vault-ui` mini-apps** inline.
  - **Persistent Memory, `/goal` & Live Voice**: Cross-chat structured memory, autonomous `/goal` verification loops, scheduled prompts, and hands-free Live Voice (`Parakeet` + `Piper` on CPU, or GPU `faster-whisper` + `Qwen3-TTS`).

![Ask AI Workspace & Multi-Provider Model Picker](docs/assets/screenshots/ask-ai.png)

---

## Learn Module (`#/learn`)

amnesia turns any study vault into a structured learning environment connected across prerequisite maps—directly accessible at `#/learn`, `#/learn/map`, `#/learn/practice`, and `#/learn/track` *(legacy `#/lernen*` links redirect automatically)*.

- **Unified Header Bar & Progress At a Glance**: Beside the **Courses / Map / Practice** switcher, compact status pills surface your active learning target progress, daily streak flame, level XP bar, and one-click due flashcard counter.
- **Linked Course Map (`#/learn/map`)**: Organize courses into color-coded **Areas** and connect prerequisites, follow-up paths, and planned AI-generatable topics with smooth Bézier dependency arrows. Selecting any course highlights its prerequisite chain and follow-up path across areas.
- **Active Practice & Spaced Repetition (`#/learn/practice`)**: Embed flashcards (`cards`), quizzes, and sandboxed code exercises directly inside Markdown notes; due items flow automatically into a Leitner box review queue with XP and streak rewards.

| Learn Overview & Status Header (`#/learn`) | Linked Course Map (`#/learn/map`) |
| :---: | :---: |
| ![Learn Module Overview](docs/assets/screenshots/learn-module.png) | ![Linked Course Map with Areas & Prerequisites](docs/assets/screenshots/learn-course-map.png) |

---

## Sandboxed Module System (v2.37+)

Extend amnesia safely with custom `.zip` modules (dashboards, importers, study tools, API integrations) built against `/api/v1/module-sdk/v1.js`.

- **Opaque Iframe Sandbox**: Every module UI renders inside a `sandbox="allow-scripts"` iframe with strict CSP (`connect-src 'none'`), communicating solely through a schema-validated `MessageChannel` RPC bridge.
- **Containerized Backend Runner**: Modules bundling server-side JavaScript (`backend`) execute inside the dedicated **`module-runner`** container (`network_mode: none`, `read_only: true`, `cap_drop: ALL`, per-slot UID isolation) over a Unix socket.
- **Host-Allowlisted Outbound Proxy**: External HTTP requests require admin-approved `net:<host>` permissions and traverse a dedicated SSRF-hardened Unix-socket proxy blocking loopback/private IP ranges and checking redirects.
- **Write Permissions, Ed25519 Trust, Widgets & Commands**: Supports granular `notes:write` / `notes:delete` grants, cryptographic **ed25519 signature verification** (`"trusted": true` requires an admin-registered public key under **Administration → Modules**), Start Page widgets, and Spotlight commands (`⌘K`).

![Installed Dashboard Module](docs/assets/screenshots/modules-dashboard.png)

---

## Quickstart (Docker Compose)

### 1. Clone and Configure

```bash
git clone https://github.com/mellnDE/amnesia.git
cd amnesia
cp .env.example .env
```

Review `.env` (or pass environment variables directly in `docker/docker-compose.yml`). Leave `AI_SECRET_KEY` blank to auto-generate a persistent encryption key inside `./data/secret.key` on first launch.

### 2. Start the Stack

```bash
cd docker
docker compose up -d --build
```

Open **`http://<server-ip>:5141`** in your browser. On first launch, the setup wizard creates your administrator account (or pre-seed headless by setting `ADMIN_USERNAME` and `ADMIN_PASSWORD`).

### Running Services & Optional Profiles

| Service | Purpose | Security Isolation |
|---|---|---|
| `vault` | Core Fastify API, Yjs/Hocuspocus sync, SQLite (`node:sqlite`), PDF/HTML exports & React web UI (`:5141`) | Unprivileged non-root container |
| `sandbox` | AI Skill & Python/Bash code execution | `network_mode: none`, `read_only: true`, `cap_drop: ALL` |
| `module-runner` | Installed module backend execution | `network_mode: none`, `read_only: true`, per-slot UID |
| `caddy` *(optional)* | Automatic HTTPS reverse proxy (`docker/Caddyfile`) | Enable via `--profile tls` |
| `voice` *(optional)* | GPU `faster-whisper` STT + `Qwen3-TTS` for Live Voice | Enable via `--profile voice` |

```bash
# Automatic HTTPS with Caddy
docker compose --profile tls up -d

# GPU-accelerated Live Voice stack
docker compose --profile voice up -d
```

> **Host Compatibility:** Runs cleanly on any standard Docker host—Linux servers, VPS, macOS, NAS systems, Proxmox, or Unraid (an example Unraid Compose Manager template is included in [`docker/unraid/README.md`](docker/unraid/README.md)).

---

### Test / Homelab Mode: Sharing Claude, Antigravity (Gemini) & ChatGPT Subscriptions

By default, personal subscription connections (`claude-code` for Claude, `antigravity` for Google Gemini, and newly added `chatgpt` connections) are **private to the user who connected them**.

For single-household homelabs, demos, or test instances where an administrator explicitly wants to share connected personal subscriptions across **all** amnesia accounts, enable the corresponding test flag(s) and toggle *"Shared with all"* in **Administration → AI**:

- **In `.env`:**
  ```env
  AI_CLAUDE_SHARE_ALL=1
  AI_ANTIGRAVITY_SHARE_ALL=1
  AI_CHATGPT_SHARE_ALL=1
  ```
- **Or directly in `docker/docker-compose.yml` under `services.vault.environment`:**
  ```yaml
  environment:
    AI_CLAUDE_SHARE_ALL: "1"
    AI_ANTIGRAVITY_SHARE_ALL: "1"
    AI_CHATGPT_SHARE_ALL: "1"
  ```

> **Note:** Leave these variables disabled on multi-tenant or public deployments; review Anthropic, Google, and OpenAI Terms of Service before sharing personal subscriptions.

---

## Architecture

```mermaid
flowchart LR
    Client["Browser / PWA / Tauri 2 App"] -->|HTTPS & WebSocket /sync| Core["amnesia Core (Fastify + Yjs + SQLite)"]
    Core <-->|Plain .md & .base files| Disk["/data/vaults/<id>"]
    Core -->|Unix Socket| Sandbox["Skill Sandbox (network: none, read-only)"]
    Core -->|Unix Socket| ModRunner["Module Runner (network: none, read-only)"]
    ModRunner -->|Allowlisted Proxy Socket| Core
    Core -->|Optional API / OAuth / CLI| AI["Claude · Gemini · ChatGPT · Ollama · SearXNG · MCP"]
```

### Monorepo Structure

| Path | Purpose |
|---|---|
| [`apps/server`](apps/server) | Fastify REST API, Hocuspocus Yjs sync, SQLite storage, AI orchestration, quotas, exports, module host & proxy |
| [`apps/web`](apps/web) | React 19 + CodeMirror 6 web client (also bundled into desktop/mobile builds) |
| [`apps/native`](apps/native) | [Tauri 2](apps/native) native apps for macOS, Windows, Linux, iOS, and Android |
| [`packages/shared`](packages/shared) | Shared TypeScript types, Zod schemas, RBAC (`can()`), i18n (`de` / `en`), offline emojis, theme & widget defaults |
| [`packages/markdown`](packages/markdown) | Obsidian-compatible Markdown parser, wikilinks, embeds, callouts, flashcards, quizzes, tags |
| [`packages/editor`](packages/editor) | CodeMirror 6 live preview extensions, wikilink/tag/`:emoji:` autocomplete & direct replacement |
| [`packages/bases`](packages/bases) | `.base` query, formula, filter, and layout engine |
| [`packages/api-client`](packages/api-client) | Typed REST & WebSocket client |
| [`modules/examples`](modules/examples) | Complete example module (`dashboard` with full view, Start Widget & SDK usage) |
| [`templates/module-template`](templates/module-template) | Minimal starter template for building your own amnesia modules |

---

## Module SDK Quickstart

Scaffold, sign, and bundle installable `.zip` modules using the built-in CLI tools:

```bash
# 1. Start from the template or inspect the Dashboard example
cp -r templates/module-template my-module

# 2. Generate an ed25519 keypair (optional, required for "trusted": true modules)
npm run module:keygen

# 3. Validate manifest, CSP rules, and permissions, then pack into a .zip
npm run module:pack -- modules/examples/dashboard
```

Install the generated `.zip` under **Administration → Modules** to review its requested permissions, `net:<host>` allowlist entries, and ed25519 signature before enabling it per user or group. See [`docs/MODULES.md`](docs/MODULES.md) for the complete SDK reference.

---

## Local Development (Without Docker)

Requires **Node.js ≥ 22.13** (built-in `node:sqlite`):

```bash
npm ci --ignore-scripts
npm run typecheck
npm test
npm run build
npm start        # http://localhost:5141
```

---

## Documentation

| Guide | Topics Covered |
|---|---|
| [User & Operations Guide (Deutsch)](docs/USER-GUIDE.md) | Deployment, vault imports, collaboration, Bases, Ask AI, Learn mode & clients |
| [Architecture](docs/ARCHITECTURE.md) | Tech stack, SQLite schema, Yjs sync engine, permissions, workers |
| [REST API](docs/API.md) | Complete HTTP & WebSocket API specification |
| [Module SDK](docs/MODULES.md) | Manifest v1, host RPC, `module-runner`, outbound proxy, widgets, ed25519 signing |
| [Ask AI](docs/AI.md) | Providers, personal connections, quotas, web search, memory, skills, MCP, `/goal` & Live Voice |
| [Bases](docs/BASES.md) | `.base` YAML syntax, formulas, filter operators, views & Obsidian parity |
| [Development](docs/DEVELOPMENT.md) | Test suites, Docker builds, Playwright E2E, contributor conventions |
| [Security Policy](SECURITY.md) | Threat model and vulnerability reporting |

---

## License

Released under the [MIT License](LICENSE). Copyright © 2026 mellnDE.
