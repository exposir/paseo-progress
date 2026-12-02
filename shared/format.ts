import { ticketElapsedMs } from "./model.ts";

export type Locale = "zh-CN" | "en";

export function formatDuration(ms: number, locale: Locale = "zh-CN", showSeconds = false): string {
  const safeMs = Math.max(0, ms);
  const safe = Math.floor(safeMs / 1000);
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;

  if (locale === "zh-CN") {
    if (hours > 0) return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
    if (minutes > 0) return showSeconds && minutes < 10 && seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分钟`;
    if (!showSeconds) return "<1 分钟";
    const tenths = Math.min(599, Math.floor(safeMs / 100));
    return `${(tenths / 10).toFixed(1)} 秒`;
  }

  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return showSeconds && minutes < 10 && seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  if (!showSeconds) return "<1m";
  const tenths = Math.min(599, Math.floor(safeMs / 100));
  return `${(tenths / 10).toFixed(1)}s`;
}

export function formatRelativeTime(iso: string, nowMs: number, locale: Locale = "zh-CN"): string {
  const diffSec = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 1000));
  if (locale === "zh-CN") {
    if (diffSec < 45) return "刚刚";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins} 分钟前`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours} 小时前`;
    return `${Math.floor(hours / 24)} 天前`;
  }
  if (diffSec < 45) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function renderDashboardText(
  dashboard: {
    run: { title: string; subtitle?: string; itemLabel: string; startedAt: string; finishedAt?: string; outcome?: string } | null;
    ticker: { text: string } | null;
    tickets: Array<{
      id: string;
      title: string;
      status: string;
      stage?: string;
      waitsFor?: string;
      elapsedMs: number;
      workingSince?: string;
      progress?: { percent?: number; eta?: string; detail?: string };
    }>;
    questions: { open: Array<{ id: string; title: string; recommend: string }> };
    deliverables?: Array<{ id: string; title: string; target: string; ticketId?: string }>;
    blockers: Array<{ id: string; kind: string; title: string; reason: string }>;
    progress: { percent: number; doneCount: number; activeCount: number; elapsedMs: number };
  },
  worktree: string,
  questionMode: string,
  nowMs: number = Date.now(),
): string {
  const lines: string[] = [
    `Worktree: ${worktree}`,
    `Question mode: ${questionMode}`,
    "",
  ];
  if (!dashboard.run) {
    lines.push('No run yet. Start one with: progress_start "<title>"');
    return lines.join("\n");
  }
  const { run, progress } = dashboard;
  const label = run.itemLabel.toLowerCase();
  const plural = progress.activeCount === 1 ? label : `${label}s`;
  lines.push(run.title);
  if (run.subtitle) lines.push(run.subtitle);
  const dur = formatDuration(progress.elapsedMs, "en", true);
  lines.push(`${progress.doneCount} of ${progress.activeCount} ${plural} done (${progress.percent}%) · elapsed ${dur}`);
  if (run.finishedAt) {
    lines.push(`Finished (${dur}): ${run.outcome ?? "Done"}`);
  }
  if (dashboard.ticker) {
    lines.push(`Now: ${dashboard.ticker.text}`);
  }
  if (dashboard.blockers.length > 0) {
    lines.push("", "Blockers:");
    for (const b of dashboard.blockers) {
      lines.push(`  [${b.kind}] ${b.title} — ${b.reason}`);
    }
  }
  if (dashboard.questions.open.length > 0) {
    lines.push("", "Open questions:");
    for (const q of dashboard.questions.open) {
      lines.push(`  ${q.id}: ${q.title} (recommend: ${q.recommend})`);
    }
  }
  if (dashboard.tickets.length > 0) {
    lines.push("", `${run.itemLabel}s:`);
    for (const t of dashboard.tickets) {
      const liveMs = ticketElapsedMs(t, nowMs);
      const timeStr = t.status === "not_started" && liveMs <= 0 ? "-" : formatDuration(liveMs, "en", true);
      const extra: string[] = [];
      if (t.stage) extra.push(`stage=${t.stage}`);
      if (t.waitsFor) extra.push(`waits=${t.waitsFor}`);
      if (t.progress?.detail) extra.push(t.progress.detail);
      else if (t.progress?.percent !== undefined) extra.push(`${t.progress.percent}%`);
      const suffix = extra.length ? ` [${extra.join(", ")}]` : "";
      lines.push(`  ${t.id}  ${t.status.padEnd(11)} ${timeStr.padStart(7)}  ${t.title}${suffix}`);
    }
  }
  if (dashboard.deliverables && dashboard.deliverables.length > 0) {
    lines.push("", "Deliverables:");
    for (const d of dashboard.deliverables) {
      lines.push(`  ${d.id}  ${d.title} — ${d.target}`);
    }
  }
  return lines.join("\n");
}
