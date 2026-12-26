# paseo-progress

[![License: MITNC-1.1](https://img.shields.io/badge/License-MITNC--1.1-red.svg)](https://github.com/the-shop/mitnc/blob/v1.1/LICENSE)

English | [简体中文](README.zh-CN.md)

A lightweight Paseo workspace progress dashboard built around **real elapsed time** and **per-workspace isolation**.

> **Origin**: Inspired by and clean-room reimplemented from [`stevecastaneda/paseo-plugins/progress`](https://github.com/stevecastaneda/paseo-plugins/tree/main/progress) (MIT). It keeps drop-in compatibility with all 11 `progress_*` MCP agent tools and the `paseo-progress` CLI contract, while redesigning the underlying data model, storage isolation, and UI to remove guessed estimates and false alerts.

## What Improved vs. Upstream `stevecastaneda/progress`

| Area | Upstream `stevecastaneda/progress` | `exposir/paseo-progress` |
| --- | --- | --- |
| **Time display** | Requires agents to guess `estimateMinutes` up front and displays `doneMin / totalMin` | Measures **real wall-clock time**: live ticking elapsed time for the active run and accumulated working duration per step (`working` live, `done` frozen, `blocked` paused, and a yielded `not_started` step keeps its accumulated time) |
| **Progress bar** | Weighted by guessed minute estimates | Equal-weight step segments (`done / active`), plus smooth partial fill only when a real measurable job reports `--progress` |
| **"Stuck" alerts** | Flags a working step as red "Stuck" the moment it passes its guessed estimate (e.g., 3 minutes) | Never alarms on guessed time; flags explicit `blocked` / manual blockers immediately, and optionally flags real inactivity only after a configurable threshold (default `20m`, can be turned off) |
| **Idle / interrupt handling** | Clock keeps running or triggers overdue alerts after an agent is interrupted or pauses for user input | Hooks `agent.turn.before`, `agent.turn.after`, `agent.close.after`, and `agent.archive.after` to **auto-pause** run and step timers whenever the agent stops, and auto-resume when it continues (excluding idle wait time) |
| **Multi-workspace & multi-agent isolation** | Workspaces sharing one checkout directory or multiple agents in one workspace overwrite the same run | Scoped by **`(workspaceId, agentId)`** (`ws-<workspaceId>__agt-<agentId>.jsonl`) across MCP tools, CLI env vars (`PASEO_WORKSPACE_ID` + `PASEO_AGENT_ID`), and per-agent Composer pills; shows a clean top session switcher whenever a workspace has ≥2 runs |
| **Skill directory safety** | Bundled `repairSkill()` can overwrite symlinks matching `.../skills/paseo-progress`, and shows persistent "skill path occupied" banners | Never writes to or modifies `~/.agents/skills`, `~/.claude/skills`, or `~/.gemini/config/skills`; zero nagging banners |
| **Codebase footprint** | Monorepo package with embedded PDF/video/HTML previewers and migration banners | Focused, minimal TypeScript + React Native plugin (~1.2k LOC) with zero external runtime dependencies beyond Paseo's standard SDK |

## Features

- **Single active step**: Declare the ordered plan at `progress_start`; Step 1 starts immediately, later steps queue, and `startNext` advances with no timer gap. Switching focus yields the previous step back to `not_started` without losing its elapsed time.
- **Real elapsed timers**: Tracks `workingSince` and accumulated `elapsedMs` per step; pauses cleanly when blocked or idle, resumes without double-counting, and freezes once done.
- **Workspace-isolated storage**: Append-only JSONL logs under `~/.local/state/paseo-progress-v2/` (or `$XDG_STATE_HOME/paseo-progress-v2/`), outside your git repositories.
- **Interactive decision questions**: Agents post structured options with a recommendation; clicking an option or typing a custom reply records the answer and sends it straight back to the asking agent.
- **Composer pill**: Shows open questions, blockers, or active step/elapsed summary above the composer; clicking opens the Explorer Progress panel.
- **Deliverables, activity feed & run history**: Keeps artifacts, milestone notes, and previous completed runs in clean tabs.
- **Bilingual UI**: Supports `简体中文` and `English` (configurable in Settings).

## Installation

### From GitHub

```bash
paseo plugin install github:exposir/paseo-progress --id progress
```

### From a local checkout (for development)

```bash
git clone https://github.com/exposir/paseo-progress.git
cd paseo-progress
npm install
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-progress --id progress
```

Make sure Paseo agent tools (`daemon.mcp.injectIntoAgents: true`) and plugins (`pluginsEnabled: true`) are enabled in `~/.paseo/config.json`. Open the panel via the workspace **Explorer → Progress** tab or `Cmd+K` → **Open Progress**.

## Agent Tools & CLI Compatibility

When an agent session opens in Paseo, the plugin automatically attaches all 11 standard tools and injects `PASEO_WORKSPACE_ID` into the session environment:

- `progress_show`
- `progress_start`
- `progress_ticket_add` (`estimateMinutes` is optional and ignored for backward compatibility)
- `progress_ticket_update` (`estimateMinutes` is optional and ignored)
- `progress_question_ask`
- `progress_question_answer`
- `progress_deliverable_add`
- `progress_activity_add`
- `progress_ticker`
- `progress_finish`
- `paseo_progress` (CLI-style argument list)

Standalone CLI usage (when running outside MCP tools):

```bash
node server/cli.ts start "Investigate issue" --item-label Step --step "Inspect logs" --step "Root cause"
node server/cli.ts ticket update T01 --status done --next
node server/cli.ts ticket add "Follow-up: Verify fix" --status not_started
node server/cli.ts ticket update T02 --status done --next
node server/cli.ts ticket update T03 --status done
node server/cli.ts finish "Root cause confirmed and fix verified"
node server/cli.ts show
```

Only one step runs at a time. `progress_ticket_add` with `status: "working"` queues as `not_started` while another step is active; use `progress_ticket_update` with `startNext: true` (CLI `--next`) when completing a step.

When `PASEO_WORKSPACE_ID` is set, CLI commands automatically target that workspace's isolated log; otherwise they fall back to a directory-hashed file (`dir-<slug>-<hash>.jsonl`).

## Settings

Under **Settings → Plugins → Progress**:

- **Question mode**: `Stop` / `Work around` (default) / `Keep building`
- **Inactivity alert**: `Off` / `10m` / `20m` (default) / `30m` / `60m`
- **Language**: `Auto` / `简体中文` / `English`

## Project Structure

```text
paseo-progress/
├── paseo-plugin.json      # Plugin manifest (id: "progress", paseo >= 0.18.1)
├── index.client.tsx       # Client entry: Explorer panel, Command Center, Settings, Composer pill
├── index.server.ts        # Server entry: RPC handlers, settings, MCP tool hook
├── shared/
│   ├── model.ts           # Event schemas, pure reducer, real elapsed time & blocker derivation
│   ├── format.ts          # Duration/relative-time formatting and plain-text dashboard renderer
│   └── contracts.ts       # Zod RPC & settings contracts
├── server/
│   ├── store.ts           # Workspace-scoped JSONL persistence
│   ├── engine.ts          # Unified command engine shared by MCP tools and CLI
│   ├── tools.ts           # 11 Paseo agent tool definitions + PASEO_WORKSPACE_ID injection
│   └── cli.ts             # Standalone Node 22+ CLI entry
├── client/
│   ├── panel.tsx          # Live Explorer dashboard UI (React Native primitives)
│   ├── pills.tsx          # Composer status pill
│   ├── settings.tsx       # Plugin settings screen
│   └── i18n.ts            # zh-CN / en strings
└── test/
    └── progress.test.ts   # Unit & CLI isolation test suite
```

## Verification

```bash
npm run typecheck
npm test
paseo plugin reload progress
```

## License

[MITNC-1.1](LICENSE) © 2026 exposir. Inspired by [`stevecastaneda/paseo-plugins`](https://github.com/stevecastaneda/paseo-plugins) (MIT).
