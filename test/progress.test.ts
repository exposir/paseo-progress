import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { formatDuration } from "../shared/format.ts";
import { reduceEvents, runElapsedMs, ticketElapsedMs, type ProgressEvent } from "../shared/model.ts";
import { runCommandArgs, runFinish, runShow, runStart, runTicketAdd, runTicketUpdate } from "../server/engine.ts";
import { loadState } from "../server/store.ts";

test("real elapsed time accumulates across pause/resume and freezes on done", () => {
  const t0 = Date.parse("2026-12-01T10:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();

  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Investigate SLS", itemLabel: "Step" },
    { type: "ticket.add", at: iso(0), id: "T01", title: "Step 01: Query logs", status: "working", stage: "Search" },
    { type: "ticket.add", at: iso(0), id: "T02", title: "Step 02: Summarize", status: "not_started", waitsFor: "T01" },
    // Blocked after 90s of working
    { type: "ticket.update", at: iso(90), id: "T01", status: "blocked", note: "Need VPN" },
    // Resumed at 150s (60s blocked should NOT count toward T01 working duration)
    { type: "ticket.update", at: iso(150), id: "T01", status: "working" },
    // Finished at 210s -> total T01 working duration = 90 + 60 = 150s
    { type: "ticket.update", at: iso(210), id: "T01", status: "done" },
    { type: "ticket.update", at: iso(210), id: "T02", status: "working" },
  ];

  // Check at t = 240s (T02 has been working for 30s)
  const { dashboard } = reduceEvents(events, t0 + 240_000, 20);
  const s1 = dashboard.tickets.find((t) => t.id === "T01")!;
  const s2 = dashboard.tickets.find((t) => t.id === "T02")!;

  assert.equal(ticketElapsedMs(s1, t0 + 240_000), 150_000);
  assert.equal(ticketElapsedMs(s2, t0 + 240_000), 30_000);
  assert.equal(runElapsedMs(dashboard.run!, t0 + 240_000), 240_000);
  assert.equal(dashboard.progress.doneCount, 1);
  assert.equal(dashboard.progress.activeCount, 2);
  assert.equal(dashboard.progress.percent, 50);
  // 30s working should NEVER trigger stale alert (threshold is 20m)
  assert.equal(dashboard.blockers.length, 0);
});

test("inactivity alert triggers only after configured staleMinutes and respects 0=off", () => {
  const t0 = Date.parse("2026-12-01T10:00:00.000Z");
  const events: ProgressEvent[] = [
    { type: "run.start", at: new Date(t0).toISOString(), title: "Long query", itemLabel: "Step" },
    { type: "ticket.add", at: new Date(t0).toISOString(), id: "T01", title: "Step 01: Query SLS", status: "working" },
  ];

  // After 4 minutes: NO false alarm (unlike estimate-based 3m overdue)
  const at4m = reduceEvents(events, t0 + 4 * 60_000, 20);
  assert.equal(at4m.dashboard.blockers.length, 0);

  // After 21 minutes with staleMinutes=20: flags stale once
  const at21m = reduceEvents(events, t0 + 21 * 60_000, 20);
  assert.equal(at21m.dashboard.blockers.length, 1);
  assert.equal(at21m.dashboard.blockers[0].kind, "stale");

  // With staleMinutes=0 (disabled): never flags stale
  const disabled = reduceEvents(events, t0 + 60 * 60_000, 0);
  assert.equal(disabled.dashboard.blockers.length, 0);
});

test("previous runs are archived cleanly when a new run starts", () => {
  const t0 = Date.parse("2026-12-01T10:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "First run", itemLabel: "Step" },
    { type: "ticket.add", at: iso(0), id: "T01", title: "Step 01", status: "working" },
    { type: "ticket.update", at: iso(60), id: "T01", status: "done" },
    { type: "run.finish", at: iso(65), outcome: "All green" },
    { type: "run.start", at: iso(120), title: "Second run", itemLabel: "Step" },
  ];
  const { dashboard } = reduceEvents(events, t0 + 130_000, 20);
  assert.equal(dashboard.run?.title, "Second run");
  assert.equal(dashboard.previousRuns.length, 1);
  assert.equal(dashboard.previousRuns[0].title, "First run");
  assert.equal(dashboard.previousRuns[0].durationMs, 65_000);
  assert.equal(dashboard.previousRuns[0].outcome, "All green");
});

test("formatDuration formats Chinese and English durations cleanly", () => {
  assert.equal(formatDuration(42_000, "zh-CN", true), "42 秒");
  assert.equal(formatDuration(42_000, "zh-CN", false), "<1 分钟");
  assert.equal(formatDuration(192_000, "zh-CN", true), "3 分 12 秒");
  assert.equal(formatDuration(192_000, "en", true), "3m 12s");
  assert.equal(formatDuration(4320_000, "zh-CN", true), "1 小时 12 分");
  assert.equal(formatDuration(4320_000, "en", true), "1h 12m");
});

test("engine + CLI full lifecycle works without estimateMinutes and accepts legacy --estimate", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-v2-test-"));
  const stateDir = join(tmp, "state");
  const workDir = join(tmp, "repo");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    let clock = Date.parse("2026-12-01T10:00:00.000Z");
    const ctx = { cwd: workDir, now: () => new Date(clock) };

    const s = await runStart(ctx, { title: "Check versions", itemLabel: "Step" });
    assert.equal(s.ok, true);

    // Works without estimateMinutes
    const a1 = await runTicketAdd(ctx, { title: "Step 01: Check Node", status: "working" });
    assert.equal(a1.ok, true);
    assert.match(a1.text, /\bT01\b/);

    // CLI wrapper accepts legacy --estimate flag without failing
    const a2 = await runCommandArgs(["ticket", "add", "Step 02: Check Python", "--estimate", "5"], ctx);
    assert.equal(a2.ok, true);
    assert.match(a2.text, /\bT02\b/);

    clock += 45_000;
    assert.equal((await runTicketUpdate(ctx, { id: "T01", status: "done" })).ok, true);
    assert.equal((await runTicketUpdate(ctx, { id: "T02", status: "working" })).ok, true);

    // Cannot finish while T02 is still working
    const badFinish = await runFinish(ctx, { outcome: "Premature" });
    assert.equal(badFinish.ok, false);
    assert.match(badFinish.text, /T02/);

    clock += 30_000;
    assert.equal((await runTicketUpdate(ctx, { id: "T02", status: "done" })).ok, true);
    assert.equal((await runFinish(ctx, { outcome: "Node & Python checked" })).ok, true);

    const shown = await runShow(ctx);
    assert.equal(shown.ok, true);
    assert.match(shown.text, /Finished/);
    assert.match(shown.text, /Node & Python checked/);

    const loaded = await loadState(workDir, { nowMs: clock });
    assert.equal(loaded.state.dashboard.progress.elapsedMs, 75_000);
    assert.equal(loaded.state.dashboard.tickets[0].elapsedMs, 45_000);
    assert.equal(loaded.state.dashboard.tickets[1].elapsedMs, 30_000);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});
