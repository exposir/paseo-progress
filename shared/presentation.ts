import { formatDuration, type Locale } from "./format.ts";
import { runElapsedMs, ticketElapsedMs, type RunState, type Ticket } from "./model.ts";

export type SegmentTone = "done" | "working" | "paused" | "blocked" | "pending";

/**
 * Mirrors Paseo's own `isAgentRunning` semantics: an agent is still working when
 * its turn is running OR it has live background work (shells/monitors left
 * running after the turn, e.g. a peer `--wait` job). Checking only `status`
 * makes the panel flip to "paused" the moment a turn ends even though the
 * background job is still progressing.
 */
export function isAgentRunning(agent: {
  status: string;
  backgroundWork?: { count?: number } | null;
}): boolean {
  return agent.status === "running" || (agent.backgroundWork?.count ?? 0) > 0;
}

export interface ProgressSegment {
  id: string;
  /** 1-based index among active (non-skipped) steps. */
  index: number;
  tone: SegmentTone;
  /** Real completion fill (0..100) inside this segment's track. */
  fillPercent: number;
  /** True when working without an explicit percent report. */
  indeterminate: boolean;
}

/**
 * Derive visual progress bar segments directly from step state so `working` steps
 * without an explicit percent never render as a solid 100%-complete bar or fake partial % block.
 */
export function buildProgressSegments(tickets: readonly Ticket[], isPaused: boolean): ProgressSegment[] {
  const active = tickets.filter((t) => t.status !== "skipped");
  return active.map((t, idx) => {
    const index = idx + 1;
    if (t.status === "done") {
      return { id: t.id, index, tone: "done", fillPercent: 100, indeterminate: false };
    }
    if (t.status === "blocked") {
      return { id: t.id, index, tone: "blocked", fillPercent: 100, indeterminate: false };
    }
    if (t.status === "working") {
      const tone: SegmentTone = isPaused ? "paused" : "working";
      if (t.progress?.percent !== undefined) {
        const fillPercent = Math.max(0, Math.min(100, Math.round(t.progress.percent)));
        return { id: t.id, index, tone, fillPercent, indeterminate: false };
      }
      return { id: t.id, index, tone, fillPercent: 0, indeterminate: true };
    }
    return { id: t.id, index, tone: "pending", fillPercent: 0, indeterminate: false };
  });
}

/** Return the 1-based visible index (among non-skipped steps) of the active working step, or null if none. */
export function findActiveStepIndex(tickets: readonly Pick<Ticket, "status">[]): number | null {
  let index = 0;
  for (const t of tickets) {
    if (t.status === "skipped") continue;
    index += 1;
    if (t.status === "working") return index;
  }
  return null;
}

const ZH_DEFAULT_LABELS: Readonly<Record<string, string>> = {
  step: "步骤",
  ticket: "事项",
  task: "任务",
};

/** Translate built-in English default item labels in Chinese UI while preserving custom labels. */
export function localizeItemLabel(rawLabel: string, locale: Locale): string {
  const trimmed = rawLabel.trim();
  if (!trimmed) return locale === "zh-CN" ? "步骤" : "Step";
  if (locale === "zh-CN") {
    const mapped = ZH_DEFAULT_LABELS[trimmed.toLowerCase()];
    if (mapped) return mapped;
  }
  return trimmed;
}

/**
 * Format honest per-step elapsed/took duration:
 * - Retroactively added `done` steps with 0ms recorded working time show nothing instead of a misleading "0.0s".
 * - Under 60s, durations display to 0.1s precision (e.g. "20.1 秒" / "20.1s"); 1..99ms shows "<0.1 秒" / "<0.1s".
 */
export function formatStepDuration(
  status: Ticket["status"],
  elapsedMs: number,
  locale: Locale,
  labels: { elapsed(dur: string): string; took(dur: string): string },
): string {
  const safeMs = Math.max(0, elapsedMs);
  const subTenth = locale === "zh-CN" ? "<0.1 秒" : "<0.1s";
  const dur = safeMs > 0 && safeMs < 100 ? subTenth : formatDuration(safeMs, locale, true);

  if (status === "working") {
    return labels.elapsed(dur);
  }
  if (status === "done") {
    if (safeMs <= 0) return "";
    return labels.took(dur);
  }
  if ((status === "blocked" || status === "not_started") && safeMs > 0) {
    return labels.elapsed(dur);
  }
  return "";
}

/**
 * Pick UI tick interval: 100ms while any visible active timer is under 60s (0.1s precision),
 * falling back to 1000ms once all active timers reach >= 60s.
 */
export function liveTickIntervalMs(
  run: Pick<RunState, "elapsedMs" | "activeSince"> | null,
  tickets: readonly Pick<Ticket, "status" | "elapsedMs" | "workingSince">[],
  nowMs: number,
): number {
  if (run && run.activeSince && runElapsedMs(run, nowMs) < 60_000) {
    return 100;
  }
  for (const t of tickets) {
    if (t.status === "working" && t.workingSince && ticketElapsedMs(t, nowMs) < 60_000) {
      return 100;
    }
  }
  return 1000;
}

/**
 * Resolve internal ticket IDs in `waitsFor` (e.g. "T01" or "T01, T02") to visible 1-based step labels
 * matching the step list and segmented progress bar.
 */
export function resolveWaitsForLabel(
  waitsFor: string,
  tickets: readonly Pick<Ticket, "id" | "status">[],
  displayItemLabel: string,
  locale: Locale,
): string {
  const indexById = new Map<string, number>();
  let seq = 0;
  for (const t of tickets) {
    if (t.status === "skipped") continue;
    seq += 1;
    indexById.set(t.id.toLowerCase(), seq);
  }

  const parts = waitsFor
    .split(/[,，]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return waitsFor;

  const sep = locale === "zh-CN" ? "、" : ", ";
  return parts
    .map((token) => {
      const idx = indexById.get(token.toLowerCase());
      if (idx === undefined) return token;
      return `${displayItemLabel} ${idx}`;
    })
    .join(sep);
}
