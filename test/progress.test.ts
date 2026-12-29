import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { formatDuration, renderDashboardText } from "../shared/format.ts";
import { reduceEvents, runElapsedMs, ticketElapsedMs, type ProgressEvent } from "../shared/model.ts";
import {
  buildProgressSegments,
  findActiveStepIndex,
  formatStepDuration,
  isAgentRunning,
  liveTickIntervalMs,
  localizeItemLabel,
  resolveWaitsForLabel,
} from "../shared/presentation.ts";
import { AGENT_ID_META_KEY, extractFocusedAgentId, resolveSelectedStream } from "../shared/selection.ts";
import {
  runCommandArgs,
  runFinish,
  runPause,
  runQuestionAnswer,
  runQuestionAsk,
  runResume,
  runShow,
  runStart,
  runTicketAdd,
  runTicketRemove,
  runTicketUpdate,
} from "../server/engine.ts";
import { listWorkspaceStreams, loadState, progressFilePath, readEvents, workspaceKey } from "../server/store.ts";
import { ANTIGRAVITY_ASK_QUESTION_GUARD, appendProviderSystemPrompts } from "../server/tools.ts";
import { countLiveBackgroundWork, shouldPauseAfterTurn } from "../server/turn-policy.ts";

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
  assert.equal(formatDuration(20_100, "zh-CN", true), "20.1 秒");
  assert.equal(formatDuration(20_100, "en", true), "20.1s");
  assert.equal(formatDuration(42_000, "zh-CN", true), "42.0 秒");
  assert.equal(formatDuration(59_999, "zh-CN", true), "59.9 秒");
  assert.equal(formatDuration(59_999, "en", true), "59.9s");
  assert.equal(formatDuration(60_000, "zh-CN", true), "1 分钟");
  assert.equal(formatDuration(60_000, "en", true), "1m");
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

test("multiple Paseo workspaces sharing the same directory stay completely isolated", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-multi-ws-"));
  const stateDir = join(tmp, "state");
  const sharedDir = join(tmp, "ai-home");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    let clock = Date.parse("2026-12-01T10:30:00.000Z");
    const wsReq = { cwd: sharedDir, workspaceId: "wks_req_89425041", now: () => new Date(clock) };
    const wsIpp = { cwd: sharedDir, workspaceId: "wks_ipp_7cd1f57f", now: () => new Date(clock) };

    // Workspace "需求" starts a run and asks a question
    assert.equal((await runStart(wsReq, { title: "调研需求 #89425041", itemLabel: "Step" })).ok, true);
    assert.equal((await runTicketAdd(wsReq, { title: "拉取需求详情", status: "working", stage: "Fetch" })).ok, true);
    assert.equal(
      (
        await runQuestionAsk(wsReq, {
          title: "确认范围",
          question: "只看主仓吗？",
          options: [{ letter: "A", label: "是" }],
          recommend: "A",
        })
      ).ok,
      true,
    );

    // Switching to workspace "IPP" (same directory!) must NOT show "需求"'s run
    const ippBefore = await loadState(sharedDir, { workspaceId: wsIpp.workspaceId, nowMs: clock });
    assert.equal(ippBefore.exists, false);
    assert.equal(ippBefore.state.dashboard.run, null);

    // Starting a separate run in "IPP" must not overwrite or disturb "需求"
    clock += 15_000;
    assert.equal((await runStart(wsIpp, { title: "排查 IPP 告警", itemLabel: "Step" })).ok, true);
    assert.equal((await runTicketAdd(wsIpp, { title: "检查 SLS 日志", status: "working" })).ok, true);

    const reqState = await loadState(sharedDir, { workspaceId: wsReq.workspaceId, nowMs: clock });
    const ippState = await loadState(sharedDir, { workspaceId: wsIpp.workspaceId, nowMs: clock });

    assert.equal(reqState.state.dashboard.run?.title, "调研需求 #89425041");
    assert.equal(reqState.state.dashboard.questions.open.length, 1);
    assert.equal(ippState.state.dashboard.run?.title, "排查 IPP 告警");
    assert.equal(ippState.state.dashboard.questions.open.length, 0);
    assert.notEqual(reqState.file, ippState.file);

    // Answering question in wsReq only affects wsReq
    assert.equal((await runQuestionAnswer(wsReq, { id: "Q1", choice: "A" })).ok, true);
    const reqAfter = await loadState(sharedDir, { workspaceId: wsReq.workspaceId, nowMs: clock });
    assert.equal(reqAfter.state.dashboard.questions.open.length, 0);
    assert.equal(reqAfter.state.dashboard.questions.answered.length, 1);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("workspaceKey scopes by workspaceId when present and falls back to dir hash otherwise", () => {
  const withWs = workspaceKey("/Users/expo/ai-home", "wks_7cd1f57f998c3720");
  const otherWs = workspaceKey("/Users/expo/ai-home", "wks_aaaa1111bbbb2222");
  const withoutWs = workspaceKey("/Users/expo/ai-home", undefined);
  const sanitized = workspaceKey("/Users/expo/ai-home", "../weird/id with spaces");

  assert.equal(withWs, "ws-wks_7cd1f57f998c3720");
  assert.notEqual(withWs, otherWs);
  assert.match(withoutWs, /^dir-ai-home-[0-9a-f]{12}$/);
  assert.ok(!sanitized.includes("/") && !sanitized.includes(".."));
});

test("CLI respects PASEO_WORKSPACE_ID env to isolate workspaces sharing one directory", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-cli-ws-"));
  const stateDir = join(tmp, "state");
  const sharedDir = join(tmp, "shared-repo");
  await mkdir(sharedDir, { recursive: true });
  const cliEntry = resolve(import.meta.dirname, "..", "server", "cli.ts");

  const runCli = (wsId: string, args: string[]) => {
    const r = spawnSync(process.execPath, [cliEntry, ...args], {
      cwd: sharedDir,
      encoding: "utf8",
      env: { ...process.env, XDG_STATE_HOME: stateDir, PASEO_WORKSPACE_ID: wsId },
    });
    assert.equal(r.status, 0, `cli failed: ${r.stdout} ${r.stderr}`);
    return r.stdout;
  };

  try {
    runCli("wks_alpha", ["start", "Alpha Task"]);
    runCli("wks_alpha", ["ticket", "add", "Step 01: Alpha work", "--status", "working"]);

    const betaShow = runCli("wks_beta", ["show"]);
    assert.match(betaShow, /No run yet/);

    runCli("wks_beta", ["start", "Beta Task"]);
    const alphaShow = runCli("wks_alpha", ["show"]);
    assert.match(alphaShow, /Alpha Task/);
    assert.doesNotMatch(alphaShow, /Beta Task/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("run.pause freezes run and step timers while idle and run.resume excludes idle time", () => {
  const t0 = Date.parse("2026-12-01T10:49:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();

  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "CR review update", itemLabel: "Step", agentId: "agt_1" },
    { type: "ticket.add", at: iso(5), id: "T01", title: "Step 01: Query CRs", status: "working", agentId: "agt_1" },
    // Agent interrupted / turn ended at +40s -> run worked 40s, T01 worked 35s
    { type: "run.pause", at: iso(40), reason: "canceled", agentId: "agt_1" },
  ];

  // 30 minutes later while idle: timers MUST stay frozen and NO stale blocker fires
  const paused = reduceEvents(events, t0 + 1800_000, 20);
  assert.equal(runElapsedMs(paused.dashboard.run!, t0 + 1800_000), 40_000);
  assert.equal(ticketElapsedMs(paused.dashboard.tickets[0], t0 + 1800_000), 35_000);
  assert.equal(paused.dashboard.run?.pausedReason, "canceled");
  assert.equal(paused.dashboard.blockers.length, 0);

  // User tells agent to continue at +1800s, agent works 25s more and finishes at +1825s
  const resumed = reduceEvents(
    [
      ...events,
      { type: "run.resume", at: iso(1800), agentId: "agt_1" },
      { type: "ticket.update", at: iso(1825), id: "T01", status: "done", agentId: "agt_1" },
      { type: "run.finish", at: iso(1825), outcome: "Done" },
    ],
    t0 + 1900_000,
    20,
  );
  assert.equal(runElapsedMs(resumed.dashboard.run!, t0 + 1900_000), 65_000);
  assert.equal(ticketElapsedMs(resumed.dashboard.tickets[0], t0 + 1900_000), 60_000);
  assert.equal(resumed.dashboard.run?.pausedReason, undefined);
});

test("runPause and runResume are idempotent and scoped to owning agentId", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-pause-"));
  const stateDir = join(tmp, "state");
  const workDir = join(tmp, "repo");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    let clock = Date.parse("2026-12-01T10:50:00.000Z");
    const owner = { cwd: workDir, workspaceId: "wks_pause", agentId: "agt_owner", now: () => new Date(clock) };
    const bystander = { cwd: workDir, workspaceId: "wks_pause", agentId: "agt_other", now: () => new Date(clock) };

    assert.equal((await runStart(owner, { title: "Owner task" })).ok, true);
    assert.equal((await runTicketAdd(owner, { title: "Step 01", status: "working" })).ok, true);

    clock += 30_000;
    // Different agent ending must NOT pause owner's run
    assert.equal(await runPause(bystander, "idle"), false);
    // Owner ending pauses once; second call is idempotent no-op
    assert.equal(await runPause(owner, "idle"), true);
    assert.equal(await runPause(owner, "idle"), false);

    clock += 600_000;
    const whilePaused = await loadState(workDir, { workspaceId: "wks_pause", agentId: "agt_owner", nowMs: clock });
    assert.equal(whilePaused.state.dashboard.progress.elapsedMs, 30_000);

    // Bystander starting a turn does NOT resume owner's run; owner does
    assert.equal(await runResume(bystander), false);
    assert.equal(await runResume(owner), true);
    assert.equal(await runResume(owner), false);

    clock += 10_000;
    const afterResume = await loadState(workDir, { workspaceId: "wks_pause", agentId: "agt_owner", nowMs: clock });
    assert.equal(afterResume.state.dashboard.progress.elapsedMs, 40_000);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("multiple agents in the same workspace stay isolated and sort running > paused > finished", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-multi-agent-"));
  const stateDir = join(tmp, "state");
  const workDir = join(tmp, "ai-home");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    let clock = Date.parse("2026-12-01T11:00:00.000Z");
    const agtFinished = { cwd: workDir, workspaceId: "wks_ipp", agentId: "agt_done", now: () => new Date(clock) };
    const agtPaused = { cwd: workDir, workspaceId: "wks_ipp", agentId: "agt_paused", now: () => new Date(clock) };
    const agtRunning = { cwd: workDir, workspaceId: "wks_ipp", agentId: "agt_live", now: () => new Date(clock) };

    // 1. Finished agent
    assert.equal((await runStart(agtFinished, { title: "Completed check" })).ok, true);
    assert.equal((await runTicketAdd(agtFinished, { title: "Step 01", status: "done" })).ok, true);
    clock += 10_000;
    assert.equal((await runFinish(agtFinished, { outcome: "OK" })).ok, true);

    // 2. Paused agent (interrupted mid-work)
    clock += 5_000;
    assert.equal((await runStart(agtPaused, { title: "CR reviewer task" })).ok, true);
    assert.equal((await runTicketAdd(agtPaused, { title: "Step 01: Query CRs", status: "working" })).ok, true);
    clock += 20_000;
    assert.equal(await runPause(agtPaused, "canceled"), true);

    // 3. Actively running agent in the same workspace
    clock += 5_000;
    assert.equal((await runStart(agtRunning, { title: "Live alarm debug" })).ok, true);
    assert.equal((await runTicketAdd(agtRunning, { title: "Step 01: Inspect SLS", status: "working" })).ok, true);
    clock += 15_000;

    const streams = await listWorkspaceStreams(workDir, "wks_ipp", { nowMs: clock });
    assert.equal(streams.length, 3);
    assert.deepEqual(
      streams.map((s) => [s.summary.agentId, s.summary.status, s.summary.title]),
      [
        ["agt_live", "running", "Live alarm debug"],
        ["agt_paused", "paused", "CR reviewer task"],
        ["agt_done", "finished", "Completed check"],
      ],
    );
    // Paused agent stays frozen at 20s even though live agent kept running
    assert.equal(streams[1].summary.elapsedMs, 20_000);
    assert.equal(streams[0].summary.elapsedMs, 15_000);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("CLI isolates multiple agents inside the same workspace via PASEO_WORKSPACE_ID + PASEO_AGENT_ID", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-cli-agt-"));
  const stateDir = join(tmp, "state");
  const sharedDir = join(tmp, "repo");
  await mkdir(sharedDir, { recursive: true });
  const cliEntry = resolve(import.meta.dirname, "..", "server", "cli.ts");

  const runCli = (agentId: string, args: string[]) => {
    const r = spawnSync(process.execPath, [cliEntry, ...args], {
      cwd: sharedDir,
      encoding: "utf8",
      env: { ...process.env, XDG_STATE_HOME: stateDir, PASEO_WORKSPACE_ID: "wks_same", PASEO_AGENT_ID: agentId },
    });
    assert.equal(r.status, 0, `cli failed: ${r.stdout} ${r.stderr}`);
    return r.stdout;
  };

  try {
    runCli("agt_one", ["start", "Agent One Task"]);
    runCli("agt_one", ["ticket", "add", "Step 01: One", "--status", "working"]);

    runCli("agt_two", ["start", "Agent Two Task"]);
    runCli("agt_two", ["ticket", "add", "Step 01: Two", "--status", "working"]);

    const showOne = runCli("agt_one", ["show"]);
    const showTwo = runCli("agt_two", ["show"]);
    assert.match(showOne, /Agent One Task/);
    assert.doesNotMatch(showOne, /Agent Two Task/);
    assert.match(showTwo, /Agent Two Task/);
    assert.doesNotMatch(showTwo, /Agent One Task/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("focus-following selection switches to focused agent tab and respects manual override", () => {
  const streams = [
    {
      streamKey: "ws-w1__agt-a1",
      agentId: "a1",
      title: "Agent A task",
      status: "running" as const,
      doneCount: 1,
      activeCount: 2,
      elapsedMs: 12_000,
      openQuestions: 0,
      blockers: 0,
      updatedAt: "2026-12-01T11:00:00.000Z",
    },
    {
      streamKey: "ws-w1__agt-a2",
      agentId: "a2",
      title: "Agent B task",
      status: "paused" as const,
      doneCount: 0,
      activeCount: 3,
      elapsedMs: 30_000,
      openQuestions: 0,
      blockers: 0,
      updatedAt: "2026-12-01T10:55:00.000Z",
    },
  ];

  // Extract focused agentId from composer metadata
  assert.equal(
    extractFocusedAgentId([{ context: "agent", agent: { metadata: { [AGENT_ID_META_KEY]: "a2" } } }]),
    "a2",
  );
  assert.equal(extractFocusedAgentId([{ context: "draft", agent: { metadata: { [AGENT_ID_META_KEY]: "a2" } } }]), null);
  assert.equal(extractFocusedAgentId([]), null);

  // Switching focus to Agent B automatically selects Agent B's stream
  assert.deepEqual(
    resolveSelectedStream({ streams, focusedAgentId: "a2", manualStreamKey: null }),
    { kind: "stream", streamKey: "ws-w1__agt-a2" },
  );

  // Switching focus to Agent C (no run yet) shows empty for Agent C rather than leaking Agent A
  assert.deepEqual(
    resolveSelectedStream({ streams, focusedAgentId: "a3", manualStreamKey: null }),
    { kind: "empty_for_agent", agentId: "a3" },
  );

  // Manual switcher click overrides focus until focus changes
  assert.deepEqual(
    resolveSelectedStream({ streams, focusedAgentId: "a3", manualStreamKey: "ws-w1__agt-a1" }),
    { kind: "stream", streamKey: "ws-w1__agt-a1" },
  );

  // When no agent focus is recorded, defaults to highest-priority stream
  assert.deepEqual(
    resolveSelectedStream({ streams, focusedAgentId: null, manualStreamKey: null }),
    { kind: "stream", streamKey: "ws-w1__agt-a1" },
  );

  // When user switches away from Agent A to a Terminal tab running a live CLI task, surface the live terminal stream
  const withTerminal = [
    {
      streamKey: "ws-w1__agt-term-t1",
      agentId: "term-t1",
      title: "Terminal agy task",
      status: "running" as const,
      doneCount: 1,
      activeCount: 3,
      elapsedMs: 5_000,
      openQuestions: 0,
      blockers: 0,
      updatedAt: "2026-12-01T11:30:00.000Z",
    },
    ...streams,
  ];
  assert.deepEqual(
    resolveSelectedStream({ streams: withTerminal, focusedAgentId: "a1", agentHasLiveFocus: false, manualStreamKey: null }),
    { kind: "stream", streamKey: "ws-w1__agt-term-t1" },
  );
  // Clicking back on Agent A restores Agent A's stream
  assert.deepEqual(
    resolveSelectedStream({ streams: withTerminal, focusedAgentId: "a1", agentHasLiveFocus: true, manualStreamKey: null }),
    { kind: "stream", streamKey: "ws-w1__agt-a1" },
  );
});

test("CLI isolates Paseo terminal sessions via PASEO_TERMINAL_ID separately from Paseo agents", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-cli-term-"));
  const stateDir = join(tmp, "state");
  const sharedDir = join(tmp, "repo");
  await mkdir(sharedDir, { recursive: true });
  const cliEntry = resolve(import.meta.dirname, "..", "server", "cli.ts");

  const runEnv = (extraEnv: Record<string, string>, args: string[]) => {
    const cleanEnv: Record<string, string | undefined> = {
      ...process.env,
      XDG_STATE_HOME: stateDir,
      PASEO_WORKSPACE_ID: "wks_ipp",
      ...extraEnv,
    };
    if (!extraEnv.PASEO_AGENT_ID) delete cleanEnv.PASEO_AGENT_ID;
    if (!extraEnv.PASEO_TERMINAL_ID) delete cleanEnv.PASEO_TERMINAL_ID;
    const r = spawnSync(process.execPath, [cliEntry, ...args], { cwd: sharedDir, encoding: "utf8", env: cleanEnv });
    assert.equal(r.status, 0, `cli failed: ${r.stdout} ${r.stderr}`);
    return r.stdout;
  };

  try {
    runEnv({ PASEO_AGENT_ID: "agt_1" }, ["start", "Agent Tab Task"]);
    runEnv({ PASEO_TERMINAL_ID: "term_99" }, ["start", "Terminal Agy Task"]);

    const agtOut = runEnv({ PASEO_AGENT_ID: "agt_1" }, ["show"]);
    const termOut = runEnv({ PASEO_TERMINAL_ID: "term_99" }, ["show"]);
    assert.match(agtOut, /Agent Tab Task/);
    assert.doesNotMatch(agtOut, /Terminal Agy Task/);
    assert.match(termOut, /Terminal Agy Task/);
    assert.doesNotMatch(termOut, /Agent Tab Task/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("buildProgressSegments keeps indeterminate working step unfilled and single-cursor queues duplicate working adds", () => {
  const t0 = Date.parse("2026-12-01T10:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "0元订单调研" },
    { type: "ticket.add", at: iso(1), id: "T01", title: "精读 PRD", status: "working" },
    // Duplicate working add while T01 is already active queues cleanly as not_started
    { type: "ticket.add", at: iso(2), id: "T02", title: "核实代码", status: "working" },
    { type: "ticket.add", at: iso(2), id: "T03", title: "输出评估", status: "not_started" },
  ];

  const { dashboard } = reduceEvents(events, t0 + 43_000, 20);
  assert.equal(dashboard.progress.percent, 0);
  assert.equal(dashboard.progress.doneCount, 0);
  assert.equal(findActiveStepIndex(dashboard.tickets), 1);
  assert.equal(dashboard.tickets[0].status, "working");
  assert.equal(dashboard.tickets[1].status, "not_started");

  const segments = buildProgressSegments(dashboard.tickets, false);
  assert.deepEqual(segments, [
    { id: "T01", index: 1, tone: "working", fillPercent: 0, indeterminate: true },
    { id: "T02", index: 2, tone: "pending", fillPercent: 0, indeterminate: false },
    { id: "T03", index: 3, tone: "pending", fillPercent: 0, indeterminate: false },
  ]);

  const pausedSegments = buildProgressSegments(dashboard.tickets, true);
  assert.equal(pausedSegments[0].tone, "paused");
  assert.equal(pausedSegments[1].tone, "pending");
  assert.equal(findActiveStepIndex([
    { status: "skipped" },
    { status: "done" },
    { status: "working" },
  ] as const), 2);
});

test("buildProgressSegments reflects explicit progress percent, blocked/done states, and filters skipped steps", () => {
  const t0 = Date.parse("2026-12-01T10:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Build pipeline" },
    { type: "ticket.add", at: iso(0), id: "T01", title: "Compile", status: "done" },
    { type: "ticket.add", at: iso(0), id: "T02", title: "Legacy lint", status: "skipped" },
    { type: "ticket.add", at: iso(0), id: "T03", title: "Upload", status: "working" },
    { type: "ticket.update", at: iso(10), id: "T03", progress: 45 },
    { type: "ticket.add", at: iso(10), id: "T04", title: "Deploy", status: "blocked" },
  ];

  const { dashboard } = reduceEvents(events, t0 + 20_000, 20);
  const segments = buildProgressSegments(dashboard.tickets, false);
  assert.deepEqual(segments, [
    { id: "T01", index: 1, tone: "done", fillPercent: 100, indeterminate: false },
    { id: "T03", index: 2, tone: "working", fillPercent: 45, indeterminate: false },
    { id: "T04", index: 3, tone: "blocked", fillPercent: 100, indeterminate: false },
  ]);
  assert.equal(dashboard.progress.percent, Math.round((1.45 / 3) * 100));
});

test("localizeItemLabel translates default English labels in Chinese UI and keeps custom labels intact", () => {
  assert.equal(localizeItemLabel("Step", "zh-CN"), "步骤");
  assert.equal(localizeItemLabel("step", "zh-CN"), "步骤");
  assert.equal(localizeItemLabel("Ticket", "zh-CN"), "事项");
  assert.equal(localizeItemLabel("Task", "zh-CN"), "任务");
  assert.equal(localizeItemLabel("阶段", "zh-CN"), "阶段");
  assert.equal(localizeItemLabel("Module", "zh-CN"), "Module");
  assert.equal(localizeItemLabel("  ", "zh-CN"), "步骤");
  assert.equal(localizeItemLabel("Step", "en"), "Step");
  assert.equal(localizeItemLabel("  ", "en"), "Step");
});

test("formatStepDuration hides 0ms retroactive done steps and formats 0.1s precision under 60s", () => {
  const zh = { elapsed: (d: string) => `已用 ${d}`, took: (d: string) => `耗时 ${d}` };
  const en = { elapsed: (d: string) => d, took: (d: string) => d };

  // Retroactively added done step (never timed): show nothing instead of "耗时 0.0 秒"
  assert.equal(formatStepDuration("done", 0, "zh-CN", zh), "");
  assert.equal(formatStepDuration("done", 0, "en", en), "");
  // Sub-100ms completed step
  assert.equal(formatStepDuration("done", 45, "zh-CN", zh), "耗时 <0.1 秒");
  assert.equal(formatStepDuration("done", 45, "en", en), "<0.1s");
  // Sub-60s completed step shows 0.1s precision
  assert.equal(formatStepDuration("done", 20_140, "zh-CN", zh), "耗时 20.1 秒");
  assert.equal(formatStepDuration("done", 20_140, "en", en), "20.1s");
  // Working step under 60s shows 0.1s precision
  assert.equal(formatStepDuration("working", 200, "zh-CN", zh), "已用 0.2 秒");
  assert.equal(formatStepDuration("working", 200, "en", en), "0.2s");
  assert.equal(formatStepDuration("working", 0, "zh-CN", zh), "已用 0.0 秒");
  // Over 60s falls back to minutes/seconds
  assert.equal(formatStepDuration("done", 75_000, "zh-CN", zh), "耗时 1 分 15 秒");
  // Blocked & not_started
  assert.equal(formatStepDuration("blocked", 0, "zh-CN", zh), "");
  assert.equal(formatStepDuration("blocked", 15_300, "zh-CN", zh), "已用 15.3 秒");
  assert.equal(formatStepDuration("not_started", 0, "zh-CN", zh), "");
  assert.equal(formatStepDuration("not_started", 15_300, "zh-CN", zh), "已用 15.3 秒");
});

test("liveTickIntervalMs uses 100ms while any active timer is under 60s and 1000ms once all exceed 60s", () => {
  const t0 = Date.parse("2026-12-01T10:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const run = { elapsedMs: 0, activeSince: iso(0) };

  // Run at 20s -> 100ms
  assert.equal(liveTickIntervalMs(run, [], t0 + 20_000), 100);
  // Run at 70s, no working step under 60s -> 1000ms
  assert.equal(
    liveTickIntervalMs(run, [{ status: "working", elapsedMs: 0, workingSince: iso(0) }], t0 + 70_000),
    1000,
  );
  // Run at 70s, but a newly started working step is only 15s in -> 100ms
  assert.equal(
    liveTickIntervalMs(run, [{ status: "working", elapsedMs: 0, workingSince: iso(55) }], t0 + 70_000),
    100,
  );
});

test("resolveWaitsForLabel maps internal ticket IDs to visible 1-based step labels", () => {
  const tickets = [
    { id: "T01", status: "done" as const },
    { id: "T02", status: "skipped" as const },
    { id: "T03", status: "working" as const },
    { id: "T04", status: "not_started" as const },
  ];
  assert.equal(resolveWaitsForLabel("T01", tickets, "步骤", "zh-CN"), "步骤 1");
  assert.equal(resolveWaitsForLabel("T01, T03", tickets, "步骤", "zh-CN"), "步骤 1、步骤 2");
  assert.equal(resolveWaitsForLabel("t03", tickets, "Step", "en"), "Step 2");
  // Unknown / external dependency strings pass through unchanged
  assert.equal(resolveWaitsForLabel("等待人工审批", tickets, "步骤", "zh-CN"), "等待人工审批");
});

test("waking a paused run via ticket.add/update resumes the active step clock while keeping single-cursor invariant", () => {
  const t0 = Date.parse("2026-12-01T10:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Single-cursor resume check" },
    { type: "ticket.add", at: iso(0), id: "T01", title: "Step 1", status: "working" },
    { type: "run.pause", at: iso(10), reason: "idle" },
    // Wake the paused run while adding T02: T01 resumes working, T02 queues cleanly as not_started
    { type: "ticket.add", at: iso(40), id: "T02", title: "Step 2", status: "working" },
  ];

  // At t=55s: T01 worked 10s before pause + 15s after wake = 25s; T02 queued with 0s.
  const { dashboard } = reduceEvents(events, t0 + 55_000, 20);
  const s1 = dashboard.tickets.find((t) => t.id === "T01")!;
  const s2 = dashboard.tickets.find((t) => t.id === "T02")!;
  assert.equal(s1.status, "working");
  assert.equal(s2.status, "not_started");
  assert.equal(ticketElapsedMs(s1, t0 + 55_000), 25_000);
  assert.equal(ticketElapsedMs(s2, t0 + 55_000), 0);
  assert.equal(runElapsedMs(dashboard.run!, t0 + 55_000), 25_000);
});

test("run.start with steps atomically starts T01 at t=0, startNext advances seamlessly, and focus switch yields previous step", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-cursor-"));
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = join(tmp, "state");
  try {
    let clock = Date.parse("2026-12-02T06:00:00.000Z");
    const ctx = { cwd: tmp, workspaceId: "wks_cursor", now: () => new Date(clock) };

    // 1. Atomic start with 3 steps via CLI flags
    const started = await runCommandArgs(
      ["start", "评估临时放开风险", "--step", "排查 Credits 与数萤门禁", "--step", "核对灰度开关", "--step", "输出评估清单"],
      ctx,
    );
    assert.equal(started.ok, true);
    assert.match(started.text, /T01 \(working\)/);
    assert.match(started.text, /T02 \(not_started\)/);
    assert.match(started.text, /T03 \(not_started\)/);

    // 2. After 20s, finish T01 with --next -> T02 starts at the exact same timestamp (zero gap)
    clock += 20_000;
    const adv = await runCommandArgs(["ticket", "update", "T01", "--status", "done", "--next"], ctx);
    assert.equal(adv.ok, true);
    assert.match(adv.text, /started T02/);

    // 3. Work 15s on T02, then switch focus directly to T03 -> T02 yields back to not_started with 15s preserved
    clock += 15_000;
    const sw = await runTicketUpdate(ctx, { id: "T03", status: "working" });
    assert.equal(sw.ok, true);
    assert.match(sw.text, /paused T02 -> not_started/);

    // 4. After 10s on T03, verify state & timings
    clock += 10_000;
    const { state } = await loadState(tmp, { workspaceId: "wks_cursor", nowMs: clock });
    const [t1, t2, t3] = state.dashboard.tickets;
    assert.equal(t1.status, "done");
    assert.equal(ticketElapsedMs(t1, clock), 20_000);
    assert.equal(t2.status, "not_started");
    assert.equal(ticketElapsedMs(t2, clock), 15_000);
    assert.equal(t3.status, "working");
    assert.equal(ticketElapsedMs(t3, clock), 10_000);
    assert.equal(findActiveStepIndex(state.dashboard.tickets), 3);
    // Total step elapsed equals exact run elapsed (45s, zero gap, zero double-counting)
    assert.equal(runElapsedMs(state.dashboard.run!, clock), 45_000);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("appendProviderSystemPrompts guards antigravity interactive sessions against ask_question without affecting other providers", () => {
  assert.deepEqual(
    appendProviderSystemPrompts({ provider: "antigravity", purpose: "interactive" }),
    [ANTIGRAVITY_ASK_QUESTION_GUARD],
  );
  // Preserves existing prompts and avoids duplicates
  assert.deepEqual(
    appendProviderSystemPrompts({
      provider: "antigravity",
      purpose: "interactive",
      appendSystemPrompt: ["existing"],
    }),
    ["existing", ANTIGRAVITY_ASK_QUESTION_GUARD],
  );
  assert.deepEqual(
    appendProviderSystemPrompts({
      provider: "antigravity",
      purpose: "interactive",
      appendSystemPrompt: [ANTIGRAVITY_ASK_QUESTION_GUARD],
    }),
    [ANTIGRAVITY_ASK_QUESTION_GUARD],
  );
  // Leaves history loads and other providers untouched
  assert.equal(appendProviderSystemPrompts({ provider: "antigravity", purpose: "history" }), undefined);
  assert.equal(appendProviderSystemPrompts({ provider: "claude", purpose: "interactive" }), undefined);
  assert.deepEqual(
    appendProviderSystemPrompts({ provider: "codex", purpose: "interactive", appendSystemPrompt: ["keep"] }),
    ["keep"],
  );
});

test("runShow renders preserved elapsed time for a yielded not_started step", () => {
  const t0 = Date.parse("2026-12-02T08:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const { dashboard } = reduceEvents(
    [
      { type: "run.start", at: iso(0), title: "Single cursor", steps: ["First", "Second"] },
      { type: "ticket.update", at: iso(10), id: "T02", status: "working" },
    ],
    t0 + 20_000,
    20,
  );

  const text = renderDashboardText(dashboard, "/tmp/repo", "work_around", t0 + 20_000);
  assert.match(text, /T01\s+not_started\s+10\.0s\s+First/);
  assert.match(text, /T02\s+working\s+10\.0s\s+Second/);
});

test("duplicate ticket.add events are idempotent and do not wake a paused run", () => {
  const t0 = Date.parse("2026-12-02T08:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Duplicate add", steps: ["Active"] },
    { type: "run.pause", at: iso(10), reason: "idle" },
    { type: "ticket.add", at: iso(20), id: "T02", title: "Queued", status: "working" },
    { type: "ticket.add", at: iso(20), id: "T02", title: "Queued duplicate", status: "working" },
  ];

  const { dashboard } = reduceEvents(events, t0 + 30_000, 20);
  assert.equal(dashboard.tickets.length, 2);
  assert.deepEqual(
    dashboard.tickets.map((t) => [t.id, t.title, t.status]),
    [
      ["T01", "Active", "working"],
      ["T02", "Queued", "not_started"],
    ],
  );
  assert.equal(dashboard.run?.activeSince, iso(20));
});

test("replayed ticket.update events cannot advance a second cursor later", () => {
  const t0 = Date.parse("2026-12-02T08:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const firstUpdate: ProgressEvent = { type: "ticket.update", at: iso(10), id: "T01", status: "done", startNext: true };
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Replay", steps: ["One", "Two", "Three"] },
    firstUpdate,
    { type: "ticket.update", at: iso(20), id: "T02", status: "done" },
    firstUpdate,
    { ...firstUpdate, at: iso(30) },
  ];

  const { dashboard } = reduceEvents(events, t0 + 40_000, 20);
  assert.deepEqual(
    dashboard.tickets.map((ticket) => [ticket.id, ticket.status]),
    [
      ["T01", "done"],
      ["T02", "done"],
      ["T03", "not_started"],
    ],
  );
});

test("event deduplication is scoped per run so identical events in a new run still apply", () => {
  const t0 = Date.parse("2026-12-02T08:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const doneUpdate: ProgressEvent = { type: "ticket.update", at: iso(10), id: "T01", status: "done" };
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "First", steps: ["One"] },
    doneUpdate,
    { type: "run.start", at: iso(20), title: "Second", steps: ["One"] },
    doneUpdate,
  ];

  const { dashboard } = reduceEvents(events, t0 + 30_000, 20);
  assert.equal(dashboard.run?.title, "Second");
  assert.equal(dashboard.tickets[0].status, "done");
  assert.equal(dashboard.tickets[0].completedAt, iso(20));
});

test("startNext does not advance a second cursor when an already finished step is updated without a transition", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-next-existing-"));
  const stateDir = join(tmp, "state");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    let clock = Date.parse("2026-12-02T08:00:00.000Z");
    const ctx = { cwd: join(tmp, "repo"), workspaceId: "wks_next_existing", now: () => new Date(clock) };
    await runStart(ctx, { title: "Advance existing", steps: ["One", "Two", "Three"] });
    await runTicketUpdate(ctx, { id: "T01", status: "done", startNext: true });
    await runTicketUpdate(ctx, { id: "T02", status: "done" });
    clock += 1_000;

    const result = await runTicketUpdate(ctx, { id: "t01", startNext: true });
    assert.equal(result.ok, true);
    assert.doesNotMatch(result.text, /started T03/);

    const { state } = await loadState(ctx.cwd, { workspaceId: ctx.workspaceId, nowMs: clock });
    assert.equal(state.dashboard.tickets.find((t) => t.id === "T03")?.status, "not_started");
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("startNext skips blocked, done, and skipped steps and resumes a paused run in one transition", () => {
  const t0 = Date.parse("2026-12-02T08:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Skip terminal steps", steps: ["One", "Blocked", "Done", "Target"] },
    { type: "ticket.update", at: iso(5), id: "T02", status: "blocked" },
    { type: "ticket.update", at: iso(6), id: "T03", status: "done" },
    { type: "run.pause", at: iso(7), reason: "idle" },
    { type: "ticket.update", at: iso(20), id: "T01", status: "done", startNext: true },
  ];

  const { dashboard } = reduceEvents(events, t0 + 30_000, 20);
  assert.equal(dashboard.tickets.find((t) => t.id === "T04")?.status, "working");
  assert.equal(dashboard.tickets.find((t) => t.id === "T04")?.workingSince, iso(20));
  assert.equal(dashboard.run?.activeSince, iso(20));
});

test("re-updating an already working step does not restart its clock", () => {
  const t0 = Date.parse("2026-12-02T08:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Idempotent working", steps: ["One"] },
    { type: "ticket.update", at: iso(10), id: "T01", status: "working" },
  ];

  const { dashboard } = reduceEvents(events, t0 + 20_000, 20);
  assert.equal(ticketElapsedMs(dashboard.tickets[0], t0 + 20_000), 20_000);
  assert.equal(runElapsedMs(dashboard.run!, t0 + 20_000), 20_000);
});

test("re-updating the active step while paused resumes it without restarting its elapsed time", () => {
  const t0 = Date.parse("2026-12-02T08:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Paused working idempotency", steps: ["One"] },
    { type: "run.pause", at: iso(10), reason: "idle" },
    { type: "ticket.update", at: iso(40), id: "T01", status: "working" },
  ];

  const { dashboard } = reduceEvents(events, t0 + 55_000, 20);
  assert.equal(ticketElapsedMs(dashboard.tickets[0], t0 + 55_000), 25_000);
  assert.equal(runElapsedMs(dashboard.run!, t0 + 55_000), 25_000);
});

test("ticket.remove of the active step promotes the next queued step", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-remove-active-"));
  const stateDir = join(tmp, "state");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    let clock = Date.parse("2026-12-02T08:00:00.000Z");
    const ctx = { cwd: join(tmp, "repo"), workspaceId: "wks_remove_active", now: () => new Date(clock) };
    await runStart(ctx, { title: "Remove active", steps: ["One", "Two"] });
    clock += 10_000;

    const removed = await runTicketRemove(ctx, "t01");
    assert.equal(removed.ok, true);
    assert.match(removed.text, /T02/);

    clock += 10_000;
    const { state } = await loadState(ctx.cwd, { workspaceId: ctx.workspaceId, nowMs: clock });
    assert.equal(state.dashboard.tickets.some((ticket) => ticket.id === "T01"), false);
    assert.equal(state.dashboard.tickets[0]?.id, "T02");
    assert.equal(state.dashboard.tickets[0]?.status, "working");
    assert.equal(ticketElapsedMs(state.dashboard.tickets[0], clock), 10_000);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("concurrent ticket adds are serialized and receive unique IDs", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-concurrent-"));
  const stateDir = join(tmp, "state");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    const ctx = { cwd: join(tmp, "repo"), workspaceId: "wks_concurrent", now: () => new Date("2026-12-02T08:00:00.000Z") };
    await runStart(ctx, { title: "Concurrent adds", steps: ["Active"] });
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) => runTicketAdd(ctx, { title: `Queued ${index}`, status: "not_started" })),
    );

    assert.ok(results.every((result) => result.ok));
    const ids = results.map((result) => /Added (T\d+)/.exec(result.text)?.[1]).filter(Boolean);
    assert.equal(new Set(ids).size, 8);

    const { state } = await loadState(ctx.cwd, { workspaceId: ctx.workspaceId, nowMs: Date.parse("2026-12-02T08:00:00.000Z") });
    assert.equal(state.dashboard.tickets.length, 9);
    assert.equal(new Set(state.dashboard.tickets.map((ticket) => ticket.id)).size, 9);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("concurrent CLI processes share the same lock and receive unique step IDs", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-concurrent-cli-"));
  const stateDir = join(tmp, "state");
  const workDir = join(tmp, "repo");
  const cliEntry = resolve(import.meta.dirname, "..", "server", "cli.ts");
  const prevXdg = process.env.XDG_STATE_HOME;
  await mkdir(workDir, { recursive: true });

  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolveRun, rejectRun) => {
      const env: Record<string, string | undefined> = {
        ...process.env,
        XDG_STATE_HOME: stateDir,
        PASEO_WORKSPACE_ID: "wks_concurrent_cli",
      };
      delete env.PASEO_AGENT_ID;
      delete env.PASEO_TERMINAL_ID;
      const child = spawn(process.execPath, [cliEntry, ...args], {
        cwd: workDir,
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.once("error", rejectRun);
      child.once("close", (status) => resolveRun({ status, stdout, stderr }));
    });

  try {
    const started = await runCli(["start", "Concurrent CLI adds", "--step", "Active"]);
    assert.equal(started.status, 0, started.stderr);
    const added = await Promise.all(
      Array.from({ length: 8 }, (_, index) => runCli(["ticket", "add", `Queued ${index}`])),
    );
    for (const result of added) assert.equal(result.status, 0, result.stderr);

    const ids = added.map((result) => /Added (T\d+)/.exec(result.stdout)?.[1]).filter(Boolean);
    assert.equal(new Set(ids).size, 8);
    process.env.XDG_STATE_HOME = stateDir;
    const { state } = await loadState(workDir, {
      workspaceId: "wks_concurrent_cli",
      nowMs: Date.parse("2026-12-02T08:00:00.000Z"),
    });
    assert.equal(state.dashboard.tickets.length, 9);
    assert.equal(new Set(state.dashboard.tickets.map((ticket) => ticket.id)).size, 9);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("out-of-order timestamps are clamped monotonically so timers cannot count backwards", () => {
  const t0 = Date.parse("2026-12-02T08:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Clock skew", steps: ["One"] },
    { type: "run.pause", at: iso(10), reason: "idle" },
    { type: "run.resume", at: iso(5) },
  ];

  const { dashboard } = reduceEvents(events, t0 + 20_000, 20);
  assert.equal(runElapsedMs(dashboard.run!, t0 + 20_000), 20_000);
  assert.equal(ticketElapsedMs(dashboard.tickets[0], t0 + 20_000), 20_000);
  assert.equal(dashboard.updatedAt, iso(10));
});

test("legacy JSONL without steps, status, or new fields still reduces compatibly", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-legacy-jsonl-"));
  const stateDir = join(tmp, "state");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    const workDir = join(tmp, "repo");
    const { file } = await progressFilePath(workDir, "wks_legacy_jsonl");
    await mkdir(dirname(file), { recursive: true });
    const t0 = Date.parse("2026-12-02T08:00:00.000Z");
    const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
    await writeFile(
      file,
      [
        JSON.stringify({ type: "run.start", at: iso(0), title: "Legacy run", itemLabel: "Step", estimateMinutes: 5 }),
        JSON.stringify({ type: "ticket.add", at: iso(0), id: "T01", title: "Legacy no status", estimateMinutes: 5 }),
        JSON.stringify({ type: "ticket.add", at: iso(0), id: "T02", title: "Legacy working", status: "working" }),
        JSON.stringify({ type: "ticket.add", at: iso(0), id: "T03", title: "Legacy parallel", status: "working" }),
      ].join("\n") + "\n",
      "utf8",
    );

    const { events } = await readEvents(file);
    assert.equal(events.length, 4);
    const { dashboard } = reduceEvents(events, t0 + 5_000, 20);
    assert.equal(dashboard.run?.title, "Legacy run");
    assert.deepEqual(
      dashboard.tickets.map((ticket) => [ticket.id, ticket.status]),
      [
        ["T01", "not_started"],
        ["T02", "working"],
        ["T03", "not_started"],
      ],
    );
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("run.resume resets stale-clock attention after a long paused interval", () => {
  const t0 = Date.parse("2026-12-02T08:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Resume stale", steps: ["One"] },
    { type: "run.pause", at: iso(10), reason: "idle" },
    { type: "run.resume", at: iso(1_300) },
  ];

  const resumed = reduceEvents(events, t0 + 1_310_000, 20);
  assert.equal(resumed.dashboard.blockers.length, 0);
  assert.equal(resumed.dashboard.tickets[0].updatedAt, iso(1_300));
});

test("ticket-linked activity resets the working stale clock", () => {
  const t0 = Date.parse("2026-12-02T08:00:00.000Z");
  const iso = (sec: number) => new Date(t0 + sec * 1000).toISOString();
  const events: ProgressEvent[] = [
    { type: "run.start", at: iso(0), title: "Activity heartbeat", steps: ["One"] },
    { type: "activity.add", at: iso(1_300), id: "A1", text: "Still running", ticketId: "T01" },
  ];

  const dashboard = reduceEvents(events, t0 + 1_310_000, 20).dashboard;
  assert.equal(dashboard.blockers.length, 0);
  assert.equal(dashboard.tickets[0].updatedAt, iso(1_300));
});

test("ticket add supports omitted status and done, and empty inputs fail without corrupting state", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-add-boundaries-"));
  const stateDir = join(tmp, "state");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    let clock = Date.parse("2026-12-02T08:00:00.000Z");
    const ctx = { cwd: join(tmp, "repo"), workspaceId: "wks_add_boundaries", now: () => new Date(clock) };
    assert.equal((await runStart(ctx, { title: "   " })).ok, false);
    await runStart(ctx, { title: "Boundaries" });
    assert.equal((await runTicketAdd(ctx, { title: "   " })).ok, false);

    const done = await runTicketAdd(ctx, { title: "Done immediately", status: "done" });
    const pending = await runTicketAdd(ctx, { title: "No status" });
    assert.equal(done.ok, true);
    assert.equal(pending.ok, true);

    clock += 1_000;
    assert.equal((await runTicketUpdate(ctx, { id: "T02", status: "done" })).ok, true);
    assert.equal((await runFinish(ctx, { outcome: "All done" })).ok, true);
    assert.equal((await runTicketAdd(ctx, { title: "After finish", status: "working" })).ok, false);

    const { state } = await loadState(ctx.cwd, { workspaceId: ctx.workspaceId, nowMs: clock });
    assert.deepEqual(
      state.dashboard.tickets.map((ticket) => [ticket.id, ticket.status]),
      [
        ["T01", "done"],
        ["T02", "done"],
      ],
    );
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("blank question answers are rejected instead of returning success for an ignored JSONL line", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-blank-answer-"));
  const stateDir = join(tmp, "state");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    let clock = Date.parse("2026-12-02T08:00:00.000Z");
    const ctx = { cwd: join(tmp, "repo"), workspaceId: "wks_blank_answer", now: () => new Date(clock) };
    await runStart(ctx, { title: "Blank answer", steps: ["One"] });
    const asked = await runQuestionAsk(ctx, {
      title: "Question",
      question: "Choose",
      options: [{ letter: "A", label: "A" }],
      recommend: "A",
    });
    assert.equal(asked.ok, true);

    const answer = await runQuestionAnswer(ctx, { id: "Q1", choice: "   " });
    assert.equal(answer.ok, false);
    const { state } = await loadState(ctx.cwd, { workspaceId: ctx.workspaceId, nowMs: clock });
    assert.equal(state.dashboard.questions.open.length, 1);
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});

test("completed turns with live background work keep the run clock active", async () => {
  assert.equal(shouldPauseAfterTurn({ kind: "completed" }, 0), true);
  assert.equal(shouldPauseAfterTurn({ kind: "completed" }, 2), false);
  assert.equal(shouldPauseAfterTurn({ kind: "canceled", reason: "user" }, 2), true);
  assert.equal(shouldPauseAfterTurn({ kind: "failed", error: { message: "boom" } }, 1), true);

  const fakePaseo = (result: unknown[] | Error) =>
    ({
      agents: {
        ref: () => ({
          backgroundWork: {
            list: async () => {
              if (result instanceof Error) throw result;
              return result;
            },
          },
        }),
      },
    }) as never;

  assert.equal(await countLiveBackgroundWork(fakePaseo([{ id: "a" }, { id: "b" }]), "agt"), 2);
  assert.equal(await countLiveBackgroundWork(fakePaseo([]), "agt"), 0);
  assert.equal(await countLiveBackgroundWork(fakePaseo(new Error("unsupported")), "agt"), 0);
});

test("an idle agent with live background work still counts as running in the panel", () => {
  assert.equal(isAgentRunning({ status: "running", backgroundWork: { count: 0 } }), true);
  assert.equal(isAgentRunning({ status: "idle", backgroundWork: { count: 0 } }), false);
  assert.equal(isAgentRunning({ status: "idle", backgroundWork: { count: 1 } }), true);
  assert.equal(isAgentRunning({ status: "idle", backgroundWork: { count: 3 } }), true);
  assert.equal(isAgentRunning({ status: "idle" }), false);
  assert.equal(isAgentRunning({ status: "idle", backgroundWork: null }), false);
  assert.equal(isAgentRunning({ status: "error", backgroundWork: { count: 0 } }), false);
});

test("superseded legacy workspace stream does not shadow or duplicate the migrated agent stream", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "paseo-progress-legacy-shadow-"));
  const stateDir = join(tmp, "state");
  const workDir = join(tmp, "repo");
  const prevXdg = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = stateDir;

  try {
    let clock = Date.parse("2026-12-01T02:55:00.000Z");
    const agentId = "ae1bd17f-9204-457b-9259-315bcf8ddf37";

    // Legacy workspace-level file left unpaused/running before agent-scoped isolation
    const legacyFile = (await progressFilePath(workDir, "wks_legacy", null)).file;
    await mkdir(join(stateDir, "paseo-progress-v2"), { recursive: true });
    await writeFile(
      legacyFile,
      [
        JSON.stringify({ type: "run.start", at: new Date(clock).toISOString(), title: "Legacy zombie run" }),
        JSON.stringify({
          type: "ticket.add",
          at: new Date(clock + 1000).toISOString(),
          id: "T01",
          title: "Stuck step",
          status: "working",
          agentId,
        }),
      ].join("\n") + "\n",
      "utf8",
    );

    // Same agent later migrated to ws-<wsId>__agt-<agentId>.jsonl and paused cleanly
    clock += 30 * 60_000;
    const agtCtx = { cwd: workDir, workspaceId: "wks_legacy", agentId, now: () => new Date(clock) };
    assert.equal((await runStart(agtCtx, { title: "Current migrated run" })).ok, true);
    assert.equal((await runTicketAdd(agtCtx, { title: "Step 01", status: "working" })).ok, true);
    clock += 10_000;
    assert.equal(await runPause(agtCtx, "idle"), true);

    const streams = await listWorkspaceStreams(workDir, "wks_legacy", { nowMs: clock + 60 * 60_000 });
    assert.equal(streams.length, 1);
    assert.equal(streams[0].summary.streamKey, `ws-wks_legacy__agt-${agentId}`);
    assert.equal(streams[0].summary.title, "Current migrated run");
    assert.equal(streams[0].summary.status, "paused");

    // Defense-in-depth: resolveSelectedStream prefers agent-scoped stream over legacy stream for same agentId
    const synthetic = [
      {
        streamKey: "ws-wks_legacy",
        agentId,
        title: "Legacy zombie run",
        status: "running" as const,
        doneCount: 0,
        activeCount: 1,
        elapsedMs: 99_999_000,
        openQuestions: 0,
        blockers: 0,
        updatedAt: "2026-12-01T02:55:01.000Z",
      },
      streams[0].summary,
    ];
    assert.deepEqual(
      resolveSelectedStream({ streams: synthetic, focusedAgentId: agentId, manualStreamKey: null }),
      { kind: "stream", streamKey: `ws-wks_legacy__agt-${agentId}` },
    );

    // A non-superseded legacy stream (different or null agentId) is still preserved
    const otherLegacyFile = (await progressFilePath(workDir, "wks_legacy_only", null)).file;
    await writeFile(
      otherLegacyFile,
      JSON.stringify({ type: "run.start", at: new Date(clock).toISOString(), title: "Standalone legacy run" }) + "\n",
      "utf8",
    );
    const legacyOnly = await listWorkspaceStreams(workDir, "wks_legacy_only", { nowMs: clock });
    assert.equal(legacyOnly.length, 1);
    assert.equal(legacyOnly[0].summary.streamKey, "ws-wks_legacy_only");
  } finally {
    if (prevXdg === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = prevXdg;
    await rm(tmp, { recursive: true, force: true });
  }
});
