# paseo-progress

A clean, lightweight Paseo workspace progress dashboard built around **real elapsed time** instead of guessed time estimates.

## Why

- **Real time, not fake estimates**: Shows live wall-clock elapsed duration for the run and actual accumulated working time per step (`已用 3 分 12 秒` while running, `耗时 2 分钟` when finished, blank before start).
- **Honest progress bar**: Equal-weight step segments (`done / active`) rather than weighting progress bars by guessed minutes.
- **No false "stuck" alarms**: Only flags explicit `blocked` items, manual blockers, or steps silent beyond a configurable real inactivity threshold (default `20m`, can be turned off in Settings).
- **Zero nagging**: No skill-installer banners, no launcher banners, and never touches or overwrites your `~/.agents/skills`, `~/.claude/skills`, or `~/.gemini/config/skills` folders.
- **Drop-in tool compatibility**: Registers the standard 11 `progress_*` MCP tools (`progress_show`, `progress_start`, `progress_ticket_add`, `progress_ticket_update`, `progress_question_ask`, `progress_question_answer`, `progress_deliverable_add`, `progress_activity_add`, `progress_ticker`, `progress_finish`, `paseo_progress`). `estimateMinutes` is accepted optionally for backwards compatibility and ignored.

## Local install

```bash
npm install
npm run typecheck
npm test
paseo plugin install /absolute/path/to/paseo-progress --id progress
```

## Development

```bash
npm run typecheck
npm test
paseo plugin reload progress
```

## License

MIT
