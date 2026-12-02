import { z } from "zod";

export const TICKET_STATUSES = ["not_started", "working", "blocked", "done", "skipped"] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const ticketStatusSchema = z.enum(TICKET_STATUSES);

export const DELIVERABLE_KINDS = ["file", "folder", "report", "screenshot", "link"] as const;
export type DeliverableKind = (typeof DELIVERABLE_KINDS)[number];
export const deliverableKindSchema = z.enum(DELIVERABLE_KINDS);

export const QUESTION_MODES = ["stop", "work_around", "keep_building"] as const;
export type QuestionMode = (typeof QUESTION_MODES)[number];
export const questionModeSchema = z.enum(QUESTION_MODES);

export const questionOptionSchema = z.object({
  letter: z.string().min(1),
  label: z.string().min(1),
  consequence: z.string().optional(),
});
export type QuestionOption = z.infer<typeof questionOptionSchema>;

export const fileRefSchema = z.object({
  target: z.string().min(1),
  label: z.string().optional(),
});
export type FileRef = z.infer<typeof fileRefSchema>;

export const ticketProgressSchema = z.object({
  percent: z.number().min(0).max(100).optional(),
  eta: z.string().optional(),
  detail: z.string().optional(),
  at: z.string(),
});
export type TicketProgress = z.infer<typeof ticketProgressSchema>;

export const PAUSE_REASONS = ["idle", "canceled", "failed", "closed"] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];
export const pauseReasonSchema = z.enum(PAUSE_REASONS);

export const progressEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("run.start"),
    at: z.string(),
    title: z.string().min(1),
    subtitle: z.string().optional(),
    itemLabel: z.string().optional(),
    steps: z.array(z.string().min(1)).optional(),
    agentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("run.pause"),
    at: z.string(),
    reason: pauseReasonSchema.default("idle"),
    agentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("run.resume"),
    at: z.string(),
    agentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("run.finish"),
    at: z.string(),
    outcome: z.string().min(1),
  }),
  z.object({
    type: z.literal("ticket.add"),
    at: z.string(),
    id: z.string().min(1),
    title: z.string().min(1),
    status: ticketStatusSchema.default("not_started"),
    stage: z.string().optional(),
    note: z.string().optional(),
    waitsFor: z.string().optional(),
    source: z.string().optional(),
    agentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("ticket.update"),
    at: z.string(),
    id: z.string().min(1),
    status: ticketStatusSchema.optional(),
    stage: z.string().optional(),
    title: z.string().optional(),
    note: z.string().optional(),
    waitsFor: z.string().optional(),
    source: z.string().optional(),
    progress: z.union([z.number().min(0).max(100), z.literal("")]).optional(),
    eta: z.string().optional(),
    detail: z.string().optional(),
    startNext: z.boolean().optional(),
    agentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("ticket.remove"),
    at: z.string(),
    id: z.string().min(1),
  }),
  z.object({
    type: z.literal("question.ask"),
    at: z.string(),
    id: z.string().min(1),
    title: z.string().min(1),
    question: z.string().min(1),
    options: z.array(questionOptionSchema).min(1),
    recommend: z.string().min(1),
    big: z.string().optional(),
    background: z.string().optional(),
    files: z.array(fileRefSchema).optional(),
    ticketId: z.string().optional(),
    agentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("question.answer"),
    at: z.string(),
    id: z.string().min(1),
    choice: z.string().min(1),
    words: z.string().optional(),
  }),
  z.object({
    type: z.literal("question.update"),
    at: z.string(),
    id: z.string().min(1),
    recommend: z.string().optional(),
    background: z.string().optional(),
    question: z.string().optional(),
    files: z.array(fileRefSchema).optional(),
  }),
  z.object({
    type: z.literal("question.remove"),
    at: z.string(),
    id: z.string().min(1),
  }),
  z.object({
    type: z.literal("deliverable.add"),
    at: z.string(),
    id: z.string().min(1),
    title: z.string().min(1),
    target: z.string().min(1),
    ticketId: z.string().optional(),
    kind: deliverableKindSchema.optional(),
  }),
  z.object({
    type: z.literal("deliverable.remove"),
    at: z.string(),
    id: z.string().min(1),
  }),
  z.object({
    type: z.literal("activity.add"),
    at: z.string(),
    id: z.string().min(1),
    text: z.string().min(1),
    ticketId: z.string().optional(),
  }),
  z.object({
    type: z.literal("activity.remove"),
    at: z.string(),
    id: z.string().min(1),
  }),
  z.object({
    type: z.literal("ticker.set"),
    at: z.string(),
    text: z.string(),
    agentId: z.string().optional(),
  }),
  z.object({
    type: z.literal("blocker.set"),
    at: z.string(),
    id: z.string().min(1),
    reason: z.string().min(1),
    ticketId: z.string().optional(),
  }),
  z.object({
    type: z.literal("blocker.clear"),
    at: z.string(),
    id: z.string().min(1),
  }),
]);
export type ProgressEvent = z.infer<typeof progressEventSchema>;

export const ticketHistoryEntrySchema = z.object({
  at: z.string(),
  status: ticketStatusSchema.optional(),
  stage: z.string().optional(),
  note: z.string().optional(),
});
export type TicketHistoryEntry = z.infer<typeof ticketHistoryEntrySchema>;

export const ticketSchema = z.object({
  id: z.string(),
  title: z.string(),
  status: ticketStatusSchema,
  stage: z.string().optional(),
  note: z.string().optional(),
  waitsFor: z.string().optional(),
  source: z.string().optional(),
  agentId: z.string().optional(),
  createdAt: z.string(),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
  workingSince: z.string().optional(),
  elapsedMs: z.number().nonnegative(),
  updatedAt: z.string(),
  progress: ticketProgressSchema.optional(),
  history: z.array(ticketHistoryEntrySchema),
});
export type Ticket = z.infer<typeof ticketSchema>;

export const questionSchema = z.object({
  id: z.string(),
  title: z.string(),
  question: z.string(),
  options: z.array(questionOptionSchema),
  recommend: z.string(),
  big: z.string().optional(),
  background: z.string().optional(),
  files: z.array(fileRefSchema),
  ticketId: z.string().optional(),
  agentId: z.string().optional(),
  askedAt: z.string(),
  answer: z
    .object({
      choice: z.string(),
      words: z.string().optional(),
      at: z.string(),
    })
    .optional(),
});
export type Question = z.infer<typeof questionSchema>;

export const deliverableSchema = z.object({
  id: z.string(),
  title: z.string(),
  target: z.string(),
  ticketId: z.string().optional(),
  kind: deliverableKindSchema.optional(),
  addedAt: z.string(),
});
export type Deliverable = z.infer<typeof deliverableSchema>;

export const activitySchema = z.object({
  id: z.string(),
  text: z.string(),
  ticketId: z.string().optional(),
  at: z.string(),
});
export type Activity = z.infer<typeof activitySchema>;

export const blockerSchema = z.object({
  id: z.string(),
  kind: z.enum(["blocked", "manual", "stale"]),
  ticketId: z.string().optional(),
  title: z.string(),
  reason: z.string(),
  since: z.string(),
});
export type Blocker = z.infer<typeof blockerSchema>;

export const runHistorySummarySchema = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
  itemLabel: z.string(),
  startedAt: z.string(),
  finishedAt: z.string().optional(),
  outcome: z.string().optional(),
  doneCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  durationMs: z.number().nonnegative(),
});
export type RunHistorySummary = z.infer<typeof runHistorySummarySchema>;

export const runStateSchema = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
  itemLabel: z.string(),
  agentId: z.string().optional(),
  startedAt: z.string(),
  activeSince: z.string().optional(),
  elapsedMs: z.number().nonnegative(),
  pausedAt: z.string().optional(),
  pausedReason: pauseReasonSchema.optional(),
  finishedAt: z.string().optional(),
  outcome: z.string().optional(),
});
export type RunState = z.infer<typeof runStateSchema>;

export const dashboardSchema = z.object({
  run: runStateSchema.nullable(),
  updatedAt: z.string().nullable(),
  ticker: z.object({ text: z.string(), since: z.string(), agentId: z.string().optional() }).nullable(),
  tickets: z.array(ticketSchema),
  questions: z.object({
    open: z.array(questionSchema),
    answered: z.array(questionSchema),
  }),
  deliverables: z.array(deliverableSchema),
  activities: z.array(activitySchema),
  blockers: z.array(blockerSchema),
  progress: z.object({
    percent: z.number().min(0).max(100),
    doneCount: z.number().int().nonnegative(),
    activeCount: z.number().int().nonnegative(),
    totalCount: z.number().int().nonnegative(),
    elapsedMs: z.number().nonnegative(),
  }),
  previousRuns: z.array(runHistorySummarySchema),
});
export type Dashboard = z.infer<typeof dashboardSchema>;

export interface NextIds {
  ticket: string;
  question: string;
  deliverable: string;
  activity: string;
  blocker: string;
}

export interface ReducedState {
  dashboard: Dashboard;
  nextIds: NextIds;
}

function parseMs(iso: string): number {
  const value = Date.parse(iso);
  return Number.isFinite(value) ? value : 0;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Real accumulated working time for a ticket, live while status === "working". */
export function ticketElapsedMs(ticket: Pick<Ticket, "elapsedMs" | "workingSince">, nowMs: number): number {
  if (!ticket.workingSince) return ticket.elapsedMs;
  const delta = Math.max(0, nowMs - parseMs(ticket.workingSince));
  return ticket.elapsedMs + delta;
}

/** First queued step in plan order. Earlier yielded steps stay part of the queue. */
export function findNextStartableTicket<T extends Pick<Ticket, "id" | "status">>(
  tickets: readonly T[],
  excludeId?: string,
): T | undefined {
  const excluded = excludeId?.toLowerCase();
  return tickets.find((ticket) => ticket.status === "not_started" && ticket.id.toLowerCase() !== excluded);
}

/** Real active duration of a run (pauses when agent is idle, freezes on finish). */
export function runElapsedMs(run: Pick<RunState, "elapsedMs" | "activeSince">, nowMs: number): number {
  if (!run.activeSince) return run.elapsedMs;
  return run.elapsedMs + Math.max(0, nowMs - parseMs(run.activeSince));
}

function closeRunInterval(run: RunState, at: string): void {
  if (!run.activeSince) return;
  run.elapsedMs += Math.max(0, parseMs(at) - parseMs(run.activeSince));
  run.activeSince = undefined;
}

function closeWorkingInterval(ticket: Ticket, at: string): void {
  if (!ticket.workingSince) return;
  const delta = Math.max(0, parseMs(at) - parseMs(ticket.workingSince));
  ticket.elapsedMs += delta;
  ticket.workingSince = undefined;
}

function wakePausedRun(run: RunState | null, tickets: Ticket[], at: string): void {
  if (!run || run.finishedAt || run.activeSince) return;
  run.activeSince = at;
  run.pausedAt = undefined;
  run.pausedReason = undefined;
  for (const existing of tickets) {
    if (existing.status === "working" && !existing.workingSince) {
      existing.workingSince = at;
      existing.updatedAt = at;
    }
  }
}

function yieldOtherWorking(tickets: Ticket[], exceptId: string, at: string): void {
  for (const existing of tickets) {
    if (existing.status !== "working" || existing.id === exceptId) continue;
    closeWorkingInterval(existing, at);
    existing.status = "not_started";
    existing.updatedAt = at;
    existing.history.push({ at, status: "not_started" });
  }
}

function activateTicket(ticket: Ticket, at: string, run: RunState | null): void {
  ticket.status = "working";
  ticket.startedAt ??= at;
  ticket.workingSince = run && !run.finishedAt && run.activeSince ? at : undefined;
  ticket.completedAt = undefined;
  ticket.updatedAt = at;
  ticket.history.push({ at, status: "working" });
}

function summarizeRun(run: RunState, tickets: Ticket[], fallbackEndIso: string): RunHistorySummary {
  const active = tickets.filter((t) => t.status !== "skipped");
  const done = active.filter((t) => t.status === "done");
  const endMs = parseMs(run.finishedAt ?? fallbackEndIso);
  return {
    title: run.title,
    subtitle: run.subtitle,
    itemLabel: run.itemLabel,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    outcome: run.outcome,
    doneCount: done.length,
    totalCount: active.length,
    durationMs: runElapsedMs(run, endMs),
  };
}

/** Pure deterministic fold of progress events into the current dashboard snapshot. */
export function reduceEvents(
  events: readonly ProgressEvent[],
  nowMs: number = Date.now(),
  staleMinutes: number = 20,
): ReducedState {
  let run: RunState | null = null;
  let updatedAt: string | null = null;
  let ticker: { text: string; since: string; agentId?: string } | null = null;
  let tickets: Ticket[] = [];
  let questions: Question[] = [];
  let deliverables: Deliverable[] = [];
  let activities: Activity[] = [];
  let manualBlockers: Array<{ id: string; reason: string; ticketId?: string; since: string }> = [];
  const previousRuns: RunHistorySummary[] = [];

  let ticketSeq = 0;
  let questionSeq = 0;
  let deliverableSeq = 0;
  let activitySeq = 0;
  let blockerSeq = 0;
  let monotonicEventMs = Number.NEGATIVE_INFINITY;
  const seenEvents = new Set<string>();

  const trackSeq = (id: string, prefix: string, current: number): number => {
    const m = new RegExp(`^${prefix}(\\d+)$`, "i").exec(id);
    return m ? Math.max(current, Number(m[1])) : current;
  };

  for (const ev of events) {
    const fingerprint = JSON.stringify(ev);
    if (ev.type === "run.start") {
      seenEvents.clear();
    } else {
      if (seenEvents.has(fingerprint)) continue;
      seenEvents.add(fingerprint);
    }
    const parsedEventMs = parseMs(ev.at);
    const eventMs = Math.max(monotonicEventMs, parsedEventMs);
    const startsNewRun = ev.type === "run.start";
    const effectiveAt = !startsNewRun && parsedEventMs < monotonicEventMs ? new Date(eventMs).toISOString() : ev.at;
    monotonicEventMs = startsNewRun ? parsedEventMs : eventMs;
    updatedAt = effectiveAt;
    switch (ev.type) {
      case "run.start": {
        if (run) {
          const previousRunEnd = new Date(Math.max(parsedEventMs, eventMs)).toISOString();
          previousRuns.unshift(summarizeRun(run, tickets, previousRunEnd));
        }
        run = {
          title: ev.title,
          subtitle: ev.subtitle,
          itemLabel: ev.itemLabel?.trim() || "Step",
          agentId: ev.agentId,
          startedAt: effectiveAt,
          activeSince: effectiveAt,
          elapsedMs: 0,
        };
        ticker = null;
        tickets = [];
        questions = [];
        deliverables = [];
        activities = [];
        manualBlockers = [];
        ticketSeq = 0;
        questionSeq = 0;
        deliverableSeq = 0;
        activitySeq = 0;
        blockerSeq = 0;
        const initialSteps = (ev.steps ?? []).map((s) => s.trim()).filter(Boolean);
        for (let i = 0; i < initialSteps.length; i++) {
          ticketSeq += 1;
          const id = `T${pad2(ticketSeq)}`;
          const status: TicketStatus = i === 0 ? "working" : "not_started";
          tickets.push({
            id,
            title: initialSteps[i],
            status,
            agentId: ev.agentId,
            createdAt: effectiveAt,
            startedAt: status === "working" ? effectiveAt : undefined,
            workingSince: status === "working" ? effectiveAt : undefined,
            elapsedMs: 0,
            updatedAt: effectiveAt,
            history: [{ at: effectiveAt, status }],
          });
        }
        break;
      }
      case "run.pause": {
        if (!run || run.finishedAt) break;
        closeRunInterval(run, effectiveAt);
        run.pausedAt = effectiveAt;
        run.pausedReason = ev.reason;
        for (const t of tickets) {
          closeWorkingInterval(t, effectiveAt);
        }
        break;
      }
      case "run.resume": {
        if (!run || run.finishedAt) break;
        if (!run.activeSince) run.activeSince = effectiveAt;
        run.pausedAt = undefined;
        run.pausedReason = undefined;
        for (const t of tickets) {
          if (t.status === "working" && !t.workingSince) {
            t.workingSince = effectiveAt;
            t.updatedAt = effectiveAt;
          }
        }
        break;
      }
      case "run.finish": {
        if (!run) break;
        closeRunInterval(run, effectiveAt);
        run.pausedAt = undefined;
        run.pausedReason = undefined;
        run.finishedAt = effectiveAt;
        run.outcome = ev.outcome;
        ticker = null;
        for (const t of tickets) {
          closeWorkingInterval(t, effectiveAt);
          t.progress = undefined;
        }
        break;
      }
      case "ticket.add": {
        if (!run || run.finishedAt) break;
        if (tickets.some((ticket) => ticket.id.toLowerCase() === ev.id.toLowerCase())) break;
        if (ev.status === "working") {
          wakePausedRun(run, tickets, effectiveAt);
        }
        ticketSeq = trackSeq(ev.id, "T", ticketSeq);
        // Single active cursor invariant: a run never runs two steps simultaneously.
        const hasActiveWorking = tickets.some((t) => t.status === "working");
        const effectiveStatus: TicketStatus = ev.status === "working" && hasActiveWorking ? "not_started" : ev.status;
        const isWorking = effectiveStatus === "working";
        const isDone = effectiveStatus === "done" || effectiveStatus === "skipped";
        const ticket: Ticket = {
          id: ev.id,
          title: ev.title,
          status: effectiveStatus,
          stage: ev.stage,
          note: ev.note,
          waitsFor: ev.waitsFor,
          source: ev.source,
          agentId: ev.agentId,
          createdAt: effectiveAt,
          startedAt: isWorking ? effectiveAt : undefined,
          completedAt: isDone ? effectiveAt : undefined,
          workingSince: isWorking && run && !run.finishedAt && run.activeSince ? effectiveAt : undefined,
          elapsedMs: 0,
          updatedAt: effectiveAt,
          history: [{ at: effectiveAt, status: effectiveStatus, stage: ev.stage, note: ev.note }],
        };
        tickets.push(ticket);
        break;
      }
      case "ticket.update": {
        const ticket = tickets.find((t) => t.id.toLowerCase() === ev.id.toLowerCase());
        if (!ticket || !run || run.finishedAt) break;
        const resultingStatus = ev.status ?? ticket.status;
        const completesNow =
          ev.status !== undefined &&
          ev.status !== ticket.status &&
          (resultingStatus === "done" || resultingStatus === "skipped");
        const next =
          ev.startNext &&
          completesNow &&
          !tickets.some((candidate) => candidate.status === "working" && candidate.id !== ticket.id)
            ? findNextStartableTicket(tickets, ticket.id)
            : undefined;
        if (ev.status === "working" || ev.progress !== undefined || next) {
          wakePausedRun(run, tickets, effectiveAt);
        }
        const prevStatus = ticket.status;
        if (ev.status === "working") {
          yieldOtherWorking(tickets, ticket.id, effectiveAt);
        }
        if (ev.status !== undefined && ev.status !== prevStatus) {
          if (prevStatus === "working") {
            closeWorkingInterval(ticket, effectiveAt);
          }
          ticket.status = ev.status;
          if (ev.status === "working") {
            ticket.startedAt ??= effectiveAt;
            ticket.workingSince = run && !run.finishedAt && run.activeSince ? effectiveAt : undefined;
            ticket.completedAt = undefined;
          } else if (ev.status === "done" || ev.status === "skipped") {
            ticket.completedAt = effectiveAt;
            ticket.progress = undefined;
          } else {
            ticket.completedAt = undefined;
          }
        }
        if (ev.stage !== undefined) ticket.stage = ev.stage === "" ? undefined : ev.stage;
        if (ev.title !== undefined) ticket.title = ev.title;
        if (ev.note !== undefined) ticket.note = ev.note === "" ? undefined : ev.note;
        if (ev.waitsFor !== undefined) ticket.waitsFor = ev.waitsFor === "" ? undefined : ev.waitsFor;
        if (ev.source !== undefined) ticket.source = ev.source === "" ? undefined : ev.source;
        if (ev.agentId !== undefined) ticket.agentId = ev.agentId;

        if (ev.progress !== undefined || ev.eta !== undefined || ev.detail !== undefined) {
          if (ticket.status !== "done" && ticket.status !== "skipped") {
            const nextProg: TicketProgress = {
              ...(ticket.progress ?? { at: effectiveAt }),
              at: effectiveAt,
            };
            if (ev.progress !== undefined) nextProg.percent = ev.progress === "" ? undefined : ev.progress;
            if (ev.eta !== undefined) nextProg.eta = ev.eta === "" ? undefined : ev.eta;
            if (ev.detail !== undefined) nextProg.detail = ev.detail === "" ? undefined : ev.detail;
            ticket.progress =
              nextProg.percent === undefined && nextProg.eta === undefined && nextProg.detail === undefined
                ? undefined
                : nextProg;
          }
        }

        ticket.updatedAt = effectiveAt;
        if (ev.status !== undefined || ev.stage !== undefined || ev.note !== undefined) {
          ticket.history.push({
            at: effectiveAt,
            status: ev.status,
            stage: ev.stage === "" ? undefined : ev.stage,
            note: ev.note === "" ? undefined : ev.note,
          });
        }

        if (next) activateTicket(next, effectiveAt, run);
        break;
      }
      case "ticket.remove": {
        if (!run || run.finishedAt) break;
        const removed = tickets.find((ticket) => ticket.id.toLowerCase() === ev.id.toLowerCase());
        tickets = tickets.filter((t) => t.id.toLowerCase() !== ev.id.toLowerCase());
        if (removed?.status === "working") {
          const next = findNextStartableTicket(tickets);
          if (next) activateTicket(next, effectiveAt, run);
        }
        break;
      }
      case "question.ask": {
        questionSeq = trackSeq(ev.id, "Q", questionSeq);
        questions.push({
          id: ev.id,
          title: ev.title,
          question: ev.question,
          options: ev.options,
          recommend: ev.recommend,
          big: ev.big,
          background: ev.background,
          files: ev.files ?? [],
          ticketId: ev.ticketId,
          agentId: ev.agentId,
          askedAt: effectiveAt,
        });
        break;
      }
      case "question.answer": {
        const q = questions.find((item) => item.id.toLowerCase() === ev.id.toLowerCase());
        if (!q) break;
        q.answer = { choice: ev.choice, words: ev.words, at: effectiveAt };
        break;
      }
      case "question.update": {
        const q = questions.find((item) => item.id.toLowerCase() === ev.id.toLowerCase());
        if (!q) break;
        if (ev.recommend !== undefined) q.recommend = ev.recommend;
        if (ev.background !== undefined) q.background = ev.background;
        if (ev.question !== undefined) q.question = ev.question;
        if (ev.files !== undefined) q.files = ev.files;
        break;
      }
      case "question.remove": {
        questions = questions.filter((item) => item.id.toLowerCase() !== ev.id.toLowerCase());
        break;
      }
      case "deliverable.add": {
        deliverableSeq = trackSeq(ev.id, "D", deliverableSeq);
        deliverables.unshift({
          id: ev.id,
          title: ev.title,
          target: ev.target,
          ticketId: ev.ticketId,
          kind: ev.kind,
          addedAt: effectiveAt,
        });
        break;
      }
      case "deliverable.remove": {
        deliverables = deliverables.filter((d) => d.id.toLowerCase() !== ev.id.toLowerCase());
        break;
      }
      case "activity.add": {
        activitySeq = trackSeq(ev.id, "A", activitySeq);
        const linkedTicket = ev.ticketId
          ? tickets.find((ticket) => ticket.id.toLowerCase() === ev.ticketId!.toLowerCase())
          : undefined;
        if (linkedTicket) linkedTicket.updatedAt = effectiveAt;
        activities.unshift({
          id: ev.id,
          text: ev.text,
          ticketId: ev.ticketId,
          at: effectiveAt,
        });
        break;
      }
      case "activity.remove": {
        activities = activities.filter((a) => a.id.toLowerCase() !== ev.id.toLowerCase());
        break;
      }
      case "ticker.set": {
        ticker = ev.text.trim() ? { text: ev.text.trim(), since: effectiveAt, agentId: ev.agentId } : null;
        break;
      }
      case "blocker.set": {
        blockerSeq = trackSeq(ev.id, "S", blockerSeq);
        manualBlockers.push({ id: ev.id, reason: ev.reason, ticketId: ev.ticketId, since: effectiveAt });
        break;
      }
      case "blocker.clear": {
        manualBlockers = manualBlockers.filter((b) => b.id.toLowerCase() !== ev.id.toLowerCase());
        break;
      }
    }
  }

  // Derive honest blockers (explicit blocked/manual, plus optional long inactivity alert).
  const blockers: Blocker[] = [];
  if (run && !run.finishedAt) {
    for (const b of manualBlockers) {
      const linked = b.ticketId ? tickets.find((t) => t.id === b.ticketId) : undefined;
      blockers.push({
        id: b.id,
        kind: "manual",
        ticketId: b.ticketId,
        title: linked ? linked.title : run.title,
        reason: b.reason,
        since: b.since,
      });
    }
    const staleThresholdMs = staleMinutes > 0 ? staleMinutes * 60_000 : 0;
    for (const t of tickets) {
      if (t.status === "blocked") {
        blockers.push({
          id: `blocked-${t.id}`,
          kind: "blocked",
          ticketId: t.id,
          title: t.title,
          reason: t.note ?? "Blocked",
          since: t.updatedAt,
        });
      } else if (t.status === "working" && t.workingSince && staleThresholdMs > 0) {
        const silentMs = Math.max(0, nowMs - parseMs(t.updatedAt));
        if (silentMs >= staleThresholdMs) {
          blockers.push({
            id: `stale-${t.id}`,
            kind: "stale",
            ticketId: t.id,
            title: t.title,
            reason: `stale:${staleMinutes}`,
            since: t.updatedAt,
          });
        }
      }
    }
  }

  // Equal-weight step completion (plus smooth partial weight for real job-reported progress).
  const activeTickets = tickets.filter((t) => t.status !== "skipped");
  const doneTickets = activeTickets.filter((t) => t.status === "done");
  const completedWeight = activeTickets.reduce((acc, t) => {
    if (t.status === "done") return acc + 1;
    if (t.status === "working" && t.progress?.percent !== undefined) {
      return acc + Math.max(0, Math.min(1, t.progress.percent / 100));
    }
    return acc;
  }, 0);
  const percent = activeTickets.length > 0 ? Math.round((completedWeight / activeTickets.length) * 100) : 0;
  const elapsedMs = run ? runElapsedMs(run, nowMs) : 0;

  const openQuestions = questions.filter((q) => !q.answer);
  const answeredQuestions = questions
    .filter((q) => Boolean(q.answer))
    .sort((a, b) => parseMs(b.answer!.at) - parseMs(a.answer!.at));

  return {
    dashboard: {
      run,
      updatedAt,
      ticker,
      tickets,
      questions: { open: openQuestions, answered: answeredQuestions },
      deliverables,
      activities,
      blockers,
      progress: {
        percent,
        doneCount: doneTickets.length,
        activeCount: activeTickets.length,
        totalCount: tickets.length,
        elapsedMs,
      },
      previousRuns: previousRuns.slice(0, 15),
    },
    nextIds: {
      ticket: `T${pad2(ticketSeq + 1)}`,
      question: `Q${questionSeq + 1}`,
      deliverable: `D${deliverableSeq + 1}`,
      activity: `A${activitySeq + 1}`,
      blocker: `S${blockerSeq + 1}`,
    },
  };
}

export function unfinishedItems(dashboard: Dashboard): string[] {
  const left: string[] = [];
  for (const t of dashboard.tickets) {
    if (t.status !== "done" && t.status !== "skipped") {
      left.push(`${t.id} (${t.status})`);
    }
  }
  for (const q of dashboard.questions.open) {
    left.push(`${q.id} (unanswered)`);
  }
  for (const b of dashboard.blockers) {
    if (b.kind === "manual") left.push(`${b.id} (blocker)`);
  }
  return left;
}
