import type { Locale } from "./format";
import type { Ticket } from "./model";

export type SegmentTone = "done" | "working" | "paused" | "blocked" | "pending";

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
 * without an explicit percent never render as a solid 100%-complete bar.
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

export function countWorkingSteps(tickets: readonly Ticket[]): number {
  let count = 0;
  for (const t of tickets) {
    if (t.status === "working") count += 1;
  }
  return count;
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
