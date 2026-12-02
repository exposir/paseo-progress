import { parseArgs } from "node:util";
import { renderDashboardText } from "../shared/format.ts";
import {
  DELIVERABLE_KINDS,
  findNextStartableTicket,
  TICKET_STATUSES,
  unfinishedItems,
  type DeliverableKind,
  type FileRef,
  type PauseReason,
  type ProgressEvent,
  type QuestionMode,
  type QuestionOption,
  type TicketStatus,
} from "../shared/model.ts";
import { appendEvent, loadState, withStateLock } from "./store.ts";

export interface ExecutionContext {
  cwd: string;
  workspaceId?: string;
  agentId?: string;
  streamKey?: string;
  questionMode?: QuestionMode;
  staleMinutes?: number;
  now?: () => Date;
}

function loadCtx(ctx: ExecutionContext, now: Date) {
  return loadState(ctx.cwd, {
    workspaceId: ctx.workspaceId,
    agentId: ctx.agentId,
    streamKey: ctx.streamKey,
    nowMs: now.getTime(),
    staleMinutes: ctx.staleMinutes ?? 20,
  });
}

function withLockedCtx<T>(
  ctx: ExecutionContext,
  now: Date,
  task: (loaded: Awaited<ReturnType<typeof loadState>>) => Promise<T>,
): Promise<T> {
  return withStateLock(
    ctx.cwd,
    {
      workspaceId: ctx.workspaceId,
      agentId: ctx.agentId,
      streamKey: ctx.streamKey,
      nowMs: now.getTime(),
      staleMinutes: ctx.staleMinutes ?? 20,
    },
    task,
  );
}

export interface ActionResult {
  ok: boolean;
  text: string;
}

const MODE_INSTRUCTIONS: Record<QuestionMode, string> = {
  stop: "Question mode is Stop: pause work until the user answers.",
  work_around: "Question mode is Work around: continue unaffected steps while waiting for the answer.",
  keep_building: "Question mode is Keep building: proceed with your recommendation unless marked --big.",
};

function normalizeStatus(raw: string | undefined): TicketStatus | undefined {
  if (raw === undefined) return undefined;
  const normalized = raw.trim().replace(/-/g, "_");
  if ((TICKET_STATUSES as readonly string[]).includes(normalized)) {
    return normalized as TicketStatus;
  }
  throw new Error(`Invalid status "${raw}". Expected one of: ${TICKET_STATUSES.join(", ")}.`);
}

function normalizePercent(raw: string | number | undefined): number | "" | undefined {
  if (raw === undefined) return undefined;
  const text = String(raw).trim();
  if (text === "") return "";
  const ratio = /^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/.exec(text);
  const value = ratio
    ? (Number(ratio[1]) / Number(ratio[2])) * 100
    : /^\d+(\.\d+)?\s*%?$/.test(text)
      ? Number(text.replace(/\s*%$/, ""))
      : Number.NaN;
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    throw new Error(`Invalid progress "${raw}". Use 0-100 or a ratio like 260/500.`);
  }
  return Math.round(value * 10) / 10;
}

function parseOptionStrings(raws: readonly string[]): QuestionOption[] {
  return raws.map((entry, idx) => {
    const eq = entry.indexOf("=");
    const letter = eq > 0 ? entry.slice(0, eq).trim() : String.fromCharCode(65 + idx);
    const rest = eq > 0 ? entry.slice(eq + 1).trim() : entry.trim();
    const pipe = rest.indexOf("|");
    if (pipe >= 0) {
      return {
        letter,
        label: rest.slice(0, pipe).trim() || letter,
        consequence: rest.slice(pipe + 1).trim() || undefined,
      };
    }
    return { letter, label: rest || letter };
  });
}

function parseFileStrings(raws: readonly string[]): FileRef[] {
  return raws.map((entry) => {
    const eq = entry.indexOf("=");
    if (eq > 0) {
      return { target: entry.slice(0, eq).trim(), label: entry.slice(eq + 1).trim() || undefined };
    }
    return { target: entry.trim() };
  });
}

function requireActiveRun(hasRun: boolean, finished: boolean): void {
  if (!hasRun) throw new Error('No active run. Call progress_start("<title>") first.');
  if (finished) throw new Error('Current run is already finished. Start a new run with progress_start("<title>").');
}

export async function runShow(ctx: ExecutionContext): Promise<ActionResult> {
  const now = ctx.now?.() ?? new Date();
  const mode = ctx.questionMode ?? "work_around";
  const { root, state } = await loadCtx(ctx, now);
  return { ok: true, text: renderDashboardText(state.dashboard, root, mode, now.getTime()) };
}

export async function runStart(
  ctx: ExecutionContext,
  input: { title: string; subtitle?: string; itemLabel?: string; steps?: readonly string[] },
): Promise<ActionResult> {
  const title = input.title.trim();
  if (!title) return { ok: false, text: "Missing run title." };
  const steps = (input.steps ?? []).map((s) => s.trim()).filter(Boolean);
  const now = ctx.now?.() ?? new Date();
  const event: ProgressEvent = {
    type: "run.start",
    at: now.toISOString(),
    title,
    subtitle: input.subtitle?.trim() || undefined,
    itemLabel: input.itemLabel?.trim() || "Step",
    steps: steps.length > 0 ? steps : undefined,
    agentId: ctx.agentId,
  };
  try {
    await withStateLock(
      ctx.cwd,
      {
        workspaceId: ctx.workspaceId,
        agentId: ctx.agentId,
        streamKey: ctx.streamKey,
        nowMs: now.getTime(),
        staleMinutes: ctx.staleMinutes ?? 20,
      },
      async ({ file }) => appendEvent(file, event),
    );
    const mode = ctx.questionMode ?? "work_around";
    const stepLines = steps.map(
      (stepTitle, i) => `  T${String(i + 1).padStart(2, "0")} (${i === 0 ? "working" : "not_started"}): ${stepTitle}`,
    );
    const summary =
      stepLines.length > 0
        ? `Started run: ${title}\n${stepLines.join("\n")}\n${MODE_INSTRUCTIONS[mode]}`
        : `Started run: ${title}\n${MODE_INSTRUCTIONS[mode]}`;
    return { ok: true, text: summary };
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runPause(ctx: ExecutionContext, reason: PauseReason = "idle"): Promise<boolean> {
  const now = ctx.now?.() ?? new Date();
  const pauseIn = (target: ExecutionContext): Promise<"handled" | "missing" | "ignored"> =>
    withLockedCtx(target, now, async (loaded) => {
      const run = loaded.state.dashboard.run;
      if (!loaded.exists || !run) return "missing";
      if (run.finishedAt || !run.activeSince) return "ignored";
      if (run.agentId && target.agentId && run.agentId !== target.agentId) return "ignored";
      await appendEvent(loaded.file, {
        type: "run.pause",
        at: now.toISOString(),
        reason,
        agentId: target.agentId,
      });
      return "handled";
    });
  const primary = await pauseIn(ctx);
  if (primary === "handled") return true;
  if (primary !== "missing" || !ctx.workspaceId || !ctx.agentId || ctx.streamKey) return false;
  return (await pauseIn({ ...ctx, agentId: undefined })) === "handled";
}

export async function runResume(ctx: ExecutionContext): Promise<boolean> {
  const now = ctx.now?.() ?? new Date();
  const resumeIn = (target: ExecutionContext): Promise<"handled" | "missing" | "ignored"> =>
    withLockedCtx(target, now, async (loaded) => {
      const run = loaded.state.dashboard.run;
      if (!loaded.exists || !run) return "missing";
      if (run.finishedAt || run.activeSince) return "ignored";
      if (run.agentId && target.agentId && run.agentId !== target.agentId) return "ignored";
      await appendEvent(loaded.file, {
        type: "run.resume",
        at: now.toISOString(),
        agentId: target.agentId,
      });
      return "handled";
    });
  const primary = await resumeIn(ctx);
  if (primary === "handled") return true;
  if (primary !== "missing" || !ctx.workspaceId || !ctx.agentId || ctx.streamKey) return false;
  return (await resumeIn({ ...ctx, agentId: undefined })) === "handled";
}

export async function runFinish(ctx: ExecutionContext, input: { outcome: string }): Promise<ActionResult> {
  const outcome = input.outcome.trim();
  if (!outcome) return { ok: false, text: "Missing outcome summary." };
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file, state }) => {
      if (!state.dashboard.run) return { ok: false, text: "No run to finish." };
      if (state.dashboard.run.finishedAt) {
        return { ok: true, text: `Run already finished: ${state.dashboard.run.title}` };
      }
      const left = unfinishedItems(state.dashboard);
      if (left.length > 0) {
        return { ok: false, text: `Cannot finish yet. Still open: ${left.join("; ")}.` };
      }
      await appendEvent(file, { type: "run.finish", at: now.toISOString(), outcome });
      return { ok: true, text: `Finished run: ${state.dashboard.run.title} — ${outcome}` };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runTicketAdd(
  ctx: ExecutionContext,
  input: {
    title: string;
    status?: string;
    stage?: string;
    note?: string;
    waitsFor?: string;
    source?: string;
  },
): Promise<ActionResult> {
  const title = input.title.trim();
  if (!title) return { ok: false, text: "Missing title." };
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file, state }) => {
      requireActiveRun(Boolean(state.dashboard.run), Boolean(state.dashboard.run?.finishedAt));
      const requestedStatus = normalizeStatus(input.status) ?? "not_started";
      const activeWorking = state.dashboard.tickets.find((t) => t.status === "working");
      const status = requestedStatus === "working" && activeWorking ? "not_started" : requestedStatus;
      const id = state.nextIds.ticket;
      await appendEvent(file, {
        type: "ticket.add",
        at: now.toISOString(),
        id,
        title,
        status,
        stage: input.stage?.trim() || undefined,
        note: input.note?.trim() || undefined,
        waitsFor: input.waitsFor?.trim() || undefined,
        source: input.source?.trim() || undefined,
        agentId: ctx.agentId,
      });
      if (requestedStatus === "working" && activeWorking) {
        return {
          ok: true,
          text: `Added ${id}: ${title} (queued as not_started while ${activeWorking.id} is active; keep work done together in one step)`,
        };
      }
      return { ok: true, text: `Added ${id}: ${title} (${status})` };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runTicketUpdate(
  ctx: ExecutionContext,
  input: {
    id: string;
    status?: string;
    stage?: string;
    title?: string;
    note?: string;
    waitsFor?: string;
    source?: string;
    progress?: number | string;
    eta?: string;
    detail?: string;
    startNext?: boolean;
  },
): Promise<ActionResult> {
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file, state }) => {
      requireActiveRun(Boolean(state.dashboard.run), Boolean(state.dashboard.run?.finishedAt));
      const existing = state.dashboard.tickets.find((t) => t.id.toLowerCase() === input.id.trim().toLowerCase());
      if (!existing) return { ok: false, text: `Unknown item "${input.id}".` };
      const status = normalizeStatus(input.status);
      const progress = normalizePercent(input.progress);
      const resultingStatus = status ?? existing.status;
      const completesNow =
        status !== undefined &&
        status !== existing.status &&
        (resultingStatus === "done" || resultingStatus === "skipped");
      const prevWorking =
        status === "working"
          ? state.dashboard.tickets.find((t) => t.status === "working" && t.id !== existing.id)
          : undefined;
      const nextCandidate =
        input.startNext &&
        completesNow &&
        !state.dashboard.tickets.some((t) => t.status === "working" && t.id !== existing.id)
          ? findNextStartableTicket(state.dashboard.tickets, existing.id)
          : undefined;
      const stage = input.stage?.trim();
      const note = input.note?.trim();
      const waitsFor = input.waitsFor?.trim();
      const source = input.source?.trim();
      const detail = input.detail?.trim();
      await appendEvent(file, {
        type: "ticket.update",
        at: now.toISOString(),
        id: existing.id,
        status,
        stage,
        title: input.title?.trim() || undefined,
        note,
        waitsFor,
        source,
        progress,
        eta: input.eta?.trim(),
        detail,
        startNext: input.startNext || undefined,
        agentId: ctx.agentId,
      });
      const parts: string[] = [resultingStatus];
      if (stage) parts.push(`stage=${stage}`);
      if (detail) parts.push(detail);
      if (prevWorking) parts.push(`paused ${prevWorking.id} -> not_started`);
      if (nextCandidate) parts.push(`started ${nextCandidate.id}`);
      return { ok: true, text: `Updated ${existing.id}: ${parts.join(", ")}` };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runTicketRemove(ctx: ExecutionContext, id: string): Promise<ActionResult> {
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file, state }) => {
      requireActiveRun(Boolean(state.dashboard.run), Boolean(state.dashboard.run?.finishedAt));
      const existing = state.dashboard.tickets.find((t) => t.id.toLowerCase() === id.trim().toLowerCase());
      if (!existing) return { ok: false, text: `Unknown item "${id}".` };
      const next =
        existing.status === "working"
          ? findNextStartableTicket(state.dashboard.tickets, existing.id)
          : undefined;
      await appendEvent(file, { type: "ticket.remove", at: now.toISOString(), id: existing.id });
      return {
        ok: true,
        text: next ? `Removed ${existing.id}; activated ${next.id}` : `Removed ${existing.id}`,
      };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runQuestionAsk(
  ctx: ExecutionContext,
  input: {
    title: string;
    question: string;
    options: QuestionOption[];
    recommend: string;
    big?: string;
    background?: string;
    files?: FileRef[];
    ticket?: string;
  },
): Promise<ActionResult> {
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file, state }) => {
      requireActiveRun(Boolean(state.dashboard.run), Boolean(state.dashboard.run?.finishedAt));
      if (!input.options.length) return { ok: false, text: "Provide at least one option." };
      const id = state.nextIds.question;
      await appendEvent(file, {
        type: "question.ask",
        at: now.toISOString(),
        id,
        title: input.title.trim(),
        question: input.question.trim(),
        options: input.options,
        recommend: input.recommend.trim(),
        big: input.big?.trim() || undefined,
        background: input.background?.trim() || undefined,
        files: input.files,
        ticketId: input.ticket?.trim() || undefined,
        agentId: ctx.agentId,
      });
      const mode = ctx.questionMode ?? "work_around";
      const guidance =
        mode === "keep_building" && input.big
          ? "Marked --big: hold affected work until the user answers."
          : MODE_INSTRUCTIONS[mode];
      return {
        ok: true,
        text: `Asked ${id}: ${input.title.trim()}\n${guidance}\nRecord the reply with progress_question_answer(id="${id}", choice, words).`,
      };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runQuestionAnswer(
  ctx: ExecutionContext,
  input: { id: string; choice: string; words?: string },
): Promise<ActionResult> {
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file, state }) => {
      const existing = [...state.dashboard.questions.open, ...state.dashboard.questions.answered].find(
        (q) => q.id.toLowerCase() === input.id.trim().toLowerCase(),
      );
      if (!existing) return { ok: false, text: `Unknown question "${input.id}".` };
      const choice = input.choice.trim();
      await appendEvent(file, {
        type: "question.answer",
        at: now.toISOString(),
        id: existing.id,
        choice,
        words: input.words?.trim() || undefined,
      });
      return { ok: true, text: `Recorded answer for ${existing.id}: ${choice}` };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runDeliverableAdd(
  ctx: ExecutionContext,
  input: { title: string; target: string; ticket?: string; kind?: DeliverableKind },
): Promise<ActionResult> {
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file, state }) => {
      requireActiveRun(Boolean(state.dashboard.run), Boolean(state.dashboard.run?.finishedAt));
      const id = state.nextIds.deliverable;
      await appendEvent(file, {
        type: "deliverable.add",
        at: now.toISOString(),
        id,
        title: input.title.trim(),
        target: input.target.trim(),
        ticketId: input.ticket?.trim() || undefined,
        kind: input.kind,
      });
      return { ok: true, text: `Added deliverable ${id}: ${input.title.trim()} (${input.target.trim()})` };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runActivityAdd(
  ctx: ExecutionContext,
  input: { text: string; ticket?: string },
): Promise<ActionResult> {
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file, state }) => {
      requireActiveRun(Boolean(state.dashboard.run), Boolean(state.dashboard.run?.finishedAt));
      const id = state.nextIds.activity;
      await appendEvent(file, {
        type: "activity.add",
        at: now.toISOString(),
        id,
        text: input.text.trim(),
        ticketId: input.ticket?.trim() || undefined,
      });
      return { ok: true, text: `Logged activity ${id}: ${input.text.trim()}` };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runTickerSet(ctx: ExecutionContext, text: string): Promise<ActionResult> {
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file, state }) => {
      requireActiveRun(Boolean(state.dashboard.run), Boolean(state.dashboard.run?.finishedAt));
      const value = text.trim();
      await appendEvent(file, { type: "ticker.set", at: now.toISOString(), text: value, agentId: ctx.agentId });
      return { ok: true, text: value ? `Ticker: ${value}` : "Cleared ticker." };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runBlockerSet(ctx: ExecutionContext, input: { reason: string; ticket?: string }): Promise<ActionResult> {
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file, state }) => {
      requireActiveRun(Boolean(state.dashboard.run), Boolean(state.dashboard.run?.finishedAt));
      const id = state.nextIds.blocker;
      await appendEvent(file, {
        type: "blocker.set",
        at: now.toISOString(),
        id,
        reason: input.reason.trim(),
        ticketId: input.ticket?.trim() || undefined,
      });
      return { ok: true, text: `Flagged blocker ${id}: ${input.reason.trim()}` };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

export async function runBlockerClear(ctx: ExecutionContext, id: string): Promise<ActionResult> {
  const now = ctx.now?.() ?? new Date();
  try {
    return await withLockedCtx(ctx, now, async ({ file }) => {
      await appendEvent(file, { type: "blocker.clear", at: now.toISOString(), id: id.trim() });
      return { ok: true, text: `Cleared blocker ${id.trim()}` };
    });
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}

const HELP_TEXT = `Usage: paseo-progress <command>

Commands:
  show
  start "<title>" [--subtitle <text>] [--item-label Step|Ticket] [--step "<step 1>" --step "<step 2>" ...]
  finish "<outcome>"
  ticket add "<title>" [--status not_started|working|blocked|done|skipped] [--stage <name>] [--note <text>] [--waits-for <id>] [--source <ref>]
  ticket update <id> [--status <status>] [--next] [--stage <name>] [--title <text>] [--note <text>] [--waits-for <id>] [--source <ref>] [--progress <pct>] [--eta <time>] [--detail <text>]
  ticket remove <id>
  question ask "<title>" "<question>" --option "A=Label | Consequence" ... --recommend <A> [--big <reason>] [--background <text>] [--file <path>] [--ticket <id>]
  question answer <id> <choice> [--words <text>]
  deliverable add "<title>" <path-or-url> [--ticket <id>] [--kind file|folder|report|screenshot|link]
  activity add "<text>" [--ticket <id>]
  ticker set "<text>" | ticker clear
  stuck set "<reason>" [--ticket <id>] | stuck clear <id>

Notes:
- start --step: the first step is working; later steps queue as not_started.
- ticket update --next: use with --status done|skipped to start the next queued step in the same transition.
- --estimate is accepted for compatibility and ignored; the dashboard tracks real elapsed time.`;

/** CLI-compatible argument dispatcher shared by `paseo_progress` tool and standalone CLI. */
export async function runCommandArgs(args: readonly string[], ctx: ExecutionContext): Promise<ActionResult> {
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    return { ok: true, text: HELP_TEXT };
  }
  const [cmd, sub, ...rest] = args;

  try {
    if (cmd === "show") return runShow(ctx);

    if (cmd === "start") {
      const parsed = parseArgs({
        args: args.slice(1),
        allowPositionals: true,
        options: {
          subtitle: { type: "string" },
          "item-label": { type: "string" },
          step: { type: "string", multiple: true },
        },
      });
      return runStart(ctx, {
        title: parsed.positionals[0] ?? "",
        subtitle: parsed.values.subtitle,
        itemLabel: parsed.values["item-label"],
        steps: parsed.values.step,
      });
    }

    if (cmd === "finish") {
      const parsed = parseArgs({ args: args.slice(1), allowPositionals: true });
      return runFinish(ctx, { outcome: parsed.positionals[0] ?? "" });
    }

    if (cmd === "ticket" && sub === "add") {
      const parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          estimate: { type: "string" },
          status: { type: "string" },
          stage: { type: "string" },
          note: { type: "string" },
          "waits-for": { type: "string" },
          source: { type: "string" },
        },
      });
      return runTicketAdd(ctx, {
        title: parsed.positionals[0] ?? "",
        status: parsed.values.status,
        stage: parsed.values.stage,
        note: parsed.values.note,
        waitsFor: parsed.values["waits-for"],
        source: parsed.values.source,
      });
    }

    if (cmd === "ticket" && sub === "update") {
      const parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          estimate: { type: "string" },
          status: { type: "string" },
          stage: { type: "string" },
          title: { type: "string" },
          note: { type: "string" },
          "waits-for": { type: "string" },
          source: { type: "string" },
          progress: { type: "string" },
          eta: { type: "string" },
          detail: { type: "string" },
          next: { type: "boolean" },
        },
      });
      return runTicketUpdate(ctx, {
        id: parsed.positionals[0] ?? "",
        status: parsed.values.status,
        stage: parsed.values.stage,
        title: parsed.values.title,
        note: parsed.values.note,
        waitsFor: parsed.values["waits-for"],
        source: parsed.values.source,
        progress: parsed.values.progress,
        eta: parsed.values.eta,
        detail: parsed.values.detail,
        startNext: parsed.values.next,
      });
    }

    if (cmd === "ticket" && sub === "remove") {
      return runTicketRemove(ctx, rest[0] ?? "");
    }

    if (cmd === "question" && sub === "ask") {
      const parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          option: { type: "string", multiple: true },
          recommend: { type: "string" },
          big: { type: "string" },
          background: { type: "string" },
          file: { type: "string", multiple: true },
          ticket: { type: "string" },
        },
      });
      return runQuestionAsk(ctx, {
        title: parsed.positionals[0] ?? "",
        question: parsed.positionals[1] ?? "",
        options: parseOptionStrings(parsed.values.option ?? []),
        recommend: parsed.values.recommend ?? "A",
        big: parsed.values.big,
        background: parsed.values.background,
        files: parsed.values.file ? parseFileStrings(parsed.values.file) : undefined,
        ticket: parsed.values.ticket,
      });
    }

    if (cmd === "question" && sub === "answer") {
      const parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { words: { type: "string" } },
      });
      return runQuestionAnswer(ctx, {
        id: parsed.positionals[0] ?? "",
        choice: parsed.positionals[1] ?? "",
        words: parsed.values.words,
      });
    }

    if (cmd === "deliverable" && sub === "add") {
      const parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ticket: { type: "string" }, kind: { type: "string" } },
      });
      const rawKind = parsed.values.kind;
      const kind = rawKind && (DELIVERABLE_KINDS as readonly string[]).includes(rawKind) ? (rawKind as DeliverableKind) : undefined;
      return runDeliverableAdd(ctx, {
        title: parsed.positionals[0] ?? "",
        target: parsed.positionals[1] ?? "",
        ticket: parsed.values.ticket,
        kind,
      });
    }

    if (cmd === "activity" && sub === "add") {
      const parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ticket: { type: "string" } },
      });
      return runActivityAdd(ctx, { text: parsed.positionals[0] ?? "", ticket: parsed.values.ticket });
    }

    if (cmd === "ticker" && sub === "set") {
      return runTickerSet(ctx, rest.join(" "));
    }

    if (cmd === "ticker" && sub === "clear") {
      return runTickerSet(ctx, "");
    }

    if (cmd === "stuck" && sub === "set") {
      const parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: { ticket: { type: "string" } },
      });
      return runBlockerSet(ctx, { reason: parsed.positionals[0] ?? "", ticket: parsed.values.ticket });
    }

    if (cmd === "stuck" && sub === "clear") {
      return runBlockerClear(ctx, rest[0] ?? "");
    }

    return { ok: false, text: `Unknown command: ${args.join(" ")}\nRun with --help for usage.` };
  } catch (err) {
    return { ok: false, text: err instanceof Error ? err.message : String(err) };
  }
}
