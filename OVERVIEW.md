Progress adds a live task dashboard to each Paseo workspace that tracks real elapsed duration instead of guessed time estimates.

Agents report runs, steps, blockers, open questions, deliverables, and live status updates through Paseo's built-in `progress_*` agent tools (or the `paseo_progress` command wrapper). The Explorer panel renders equal-weight step progress alongside live wall-clock elapsed time for the active run and each step.

## Setup

Requires Paseo 0.16.0 or later and Node.js 22.18 or later on the daemon host. Enable Paseo agent tools in daemon configuration so agents receive the `progress_*` tools automatically when a session opens.

Open the **Progress** tab in a workspace's Explorer drawer or press `Cmd+K` / `Ctrl+K` and select **Open Progress**.

## Capabilities and data access

- **Single active step and real elapsed time**: Declares an ordered plan up front, runs one step at a time, advances with `startNext`, and tracks wall-clock working time per step (pausing cleanly when blocked and freezing when done). Legacy `estimateMinutes` arguments are accepted as optional for compatibility and ignored.
- **Honest inactivity alerts**: Flags explicit `blocked` items and manual blockers immediately, and optionally flags working steps only after a configurable inactivity threshold (default 20 minutes, configurable or disabled in Settings).
- **Decision questions**: Displays agent questions with recommended options and sends your selected choice or custom reply directly back to the asking agent.
- **Deliverables, activity, and run history**: Lists recorded artifacts, milestone notes, and previous completed runs in the same panel.
- **Local-only storage**: Appends JSONL event logs under `~/.local/state/paseo-progress-v2/` (or `$XDG_STATE_HOME/paseo-progress-v2/`) on the daemon host outside your git repositories. Makes no external network requests and never modifies your local skill directories.
