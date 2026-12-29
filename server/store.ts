import { createHash } from "node:crypto";
import { appendFile, mkdir, open, readdir, readFile, realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { WorkspaceStreamSummary } from "../shared/contracts.ts";
import { progressEventSchema, reduceEvents, type ProgressEvent, type ReducedState } from "../shared/model.ts";

const STATE_FOLDER = "paseo-progress-v2";
const LOCK_TIMEOUT_MS = 15_000;
const LOCK_STALE_MS = 5_000;

export function stateRootDir(): string {
  const xdg = process.env.XDG_STATE_HOME?.trim();
  if (xdg) return join(xdg, STATE_FOLDER);
  return join(homedir(), ".local", "state", STATE_FOLDER);
}

export async function canonicalDirectory(inputDir: string): Promise<string> {
  const abs = resolve(inputDir);
  try {
    return await realpath(abs);
  } catch {
    return abs;
  }
}

function sanitizeId(raw: string | null | undefined, maxLen = 80): string {
  return (raw?.trim().replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "") ?? "").slice(0, maxLen);
}

export function workspaceKey(
  canonicalDir: string,
  workspaceId?: string | null,
  agentId?: string | null,
): string {
  const cleanWs = sanitizeId(workspaceId, 80);
  if (cleanWs) {
    const cleanAgent = sanitizeId(agentId, 64);
    return cleanAgent ? `ws-${cleanWs}__agt-${cleanAgent}` : `ws-${cleanWs}`;
  }
  const base = basename(canonicalDir).replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";
  const hash = createHash("sha256").update(canonicalDir).digest("hex").slice(0, 12);
  return `dir-${base.slice(0, 40)}-${hash}`;
}

export async function progressFilePath(
  directory: string,
  workspaceId?: string | null,
  agentId?: string | null,
): Promise<{ root: string; streamKey: string; file: string }> {
  const root = await canonicalDirectory(directory);
  const streamKey = workspaceKey(root, workspaceId, agentId);
  const file = join(stateRootDir(), `${streamKey}.jsonl`);
  return { root, streamKey, file };
}

export function filePathForStreamKey(streamKey: string): string {
  const safe = sanitizeId(streamKey, 160) || "workspace";
  return join(stateRootDir(), `${safe}.jsonl`);
}

export async function readEvents(file: string): Promise<{ exists: boolean; events: ProgressEvent[] }> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { exists: false, events: [] };
    }
    throw err;
  }

  const events: ProgressEvent[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = progressEventSchema.safeParse(JSON.parse(trimmed));
      if (parsed.success) events.push(parsed.data);
    } catch {
      // Ignore partial or malformed trailing lines so a crashed write never breaks the panel.
    }
  }
  return { exists: true, events };
}

export async function appendEvent(file: string, event: ProgressEvent): Promise<void> {
  await mkdir(stateRootDir(), { recursive: true });
  const parsed = progressEventSchema.safeParse(event);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "<event>"}: ${issue.message}`);
    throw new Error(`Invalid progress event: ${issues.join("; ")}`);
  }
  await appendFile(file, `${JSON.stringify(parsed.data)}\n`, "utf8");
}

export interface LoadOptions {
  workspaceId?: string | null;
  agentId?: string | null;
  streamKey?: string | null;
  nowMs?: number;
  staleMinutes?: number;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

async function withFileLock<T>(file: string, task: () => Promise<T>): Promise<T> {
  await mkdir(stateRootDir(), { recursive: true });
  const lockFile = `${file}.lock`;
  const startedAt = Date.now();
  let handle: Awaited<ReturnType<typeof open>> | undefined;

  while (!handle) {
    try {
      handle = await open(lockFile, "wx");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      if (Date.now() - startedAt >= LOCK_TIMEOUT_MS) {
        throw new Error(`Timed out waiting for progress state lock: ${lockFile}`);
      }
      try {
        const lockStat = await stat(lockFile);
        if (Date.now() - lockStat.mtimeMs >= LOCK_STALE_MS) {
          await rm(lockFile, { force: true });
          continue;
        }
      } catch (statErr) {
        if ((statErr as NodeJS.ErrnoException).code !== "ENOENT") throw statErr;
        continue;
      }
      await delay(10);
    }
  }

  try {
    await handle.writeFile(`${process.pid}\n`, "utf8");
    return await task();
  } catch (err) {
    await rm(lockFile, { force: true }).catch(() => undefined);
    throw err;
  } finally {
    await handle.close().catch(() => undefined);
    await rm(lockFile, { force: true }).catch(() => undefined);
  }
}

function resolveStreamKey(root: string, options: LoadOptions): string {
  return options.streamKey?.trim()
    ? sanitizeId(options.streamKey, 160)
    : workspaceKey(root, options.workspaceId, options.agentId);
}

/** Serialize a read-modify-append transaction for one progress stream. */
export async function withStateLock<T>(
  directory: string,
  options: LoadOptions,
  task: (loaded: Awaited<ReturnType<typeof loadState>>) => Promise<T>,
): Promise<T> {
  const root = await canonicalDirectory(directory);
  const streamKey = resolveStreamKey(root, options);
  const file = join(stateRootDir(), `${streamKey}.jsonl`);
  return withFileLock(file, async () => task(await loadState(directory, options)));
}

export async function loadState(
  directory: string,
  options: LoadOptions = {},
): Promise<{ exists: boolean; root: string; streamKey: string; file: string; state: ReducedState }> {
  const root = await canonicalDirectory(directory);
  const streamKey = resolveStreamKey(root, options);
  const file = join(stateRootDir(), `${streamKey}.jsonl`);
  const { exists, events } = await readEvents(file);
  const state = reduceEvents(events, options.nowMs ?? Date.now(), options.staleMinutes ?? 20);
  return { exists, root, streamKey, file, state };
}

export interface LoadedWorkspaceStream {
  summary: WorkspaceStreamSummary;
  file: string;
  state: ReducedState;
}

const STATUS_RANK: Record<WorkspaceStreamSummary["status"], number> = {
  running: 0,
  paused: 1,
  finished: 2,
};

/** Discovers every active/historical progress stream belonging to a Paseo workspace. */
export async function listWorkspaceStreams(
  directory: string,
  workspaceId: string,
  options: { nowMs?: number; staleMinutes?: number } = {},
): Promise<LoadedWorkspaceStream[]> {
  const cleanWs = sanitizeId(workspaceId, 80);
  if (!cleanWs) return [];

  let entries: string[];
  try {
    entries = await readdir(stateRootDir());
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }

  const exactFile = `ws-${cleanWs}.jsonl`;
  const agentPrefix = `ws-${cleanWs}__agt-`;
  const matching = entries.filter(
    (name) => name === exactFile || (name.startsWith(agentPrefix) && name.endsWith(".jsonl")),
  );

  const nowMs = options.nowMs ?? Date.now();
  const staleMinutes = options.staleMinutes ?? 20;
  const loaded: LoadedWorkspaceStream[] = [];

  for (const name of matching) {
    const streamKey = name.slice(0, -".jsonl".length);
    const file = join(stateRootDir(), name);
    const { exists, events } = await readEvents(file);
    if (!exists || events.length === 0) continue;
    const state = reduceEvents(events, nowMs, staleMinutes);
    const run = state.dashboard.run;
    if (!run) continue;

    const status: WorkspaceStreamSummary["status"] = run.finishedAt
      ? "finished"
      : run.activeSince
        ? "running"
        : "paused";
    const agentFromName = name.startsWith(agentPrefix)
      ? streamKey.slice(`ws-${cleanWs}__agt-`.length)
      : null;
    const inferredAgentId =
      run.agentId ??
      agentFromName ??
      state.dashboard.tickets.find((t) => t.agentId)?.agentId ??
      state.dashboard.questions.open.find((q) => q.agentId)?.agentId ??
      state.dashboard.ticker?.agentId ??
      null;

    loaded.push({
      file,
      state,
      summary: {
        streamKey,
        agentId: inferredAgentId,
        title: run.title,
        status,
        doneCount: state.dashboard.progress.doneCount,
        activeCount: state.dashboard.progress.activeCount,
        elapsedMs: state.dashboard.progress.elapsedMs,
        openQuestions: state.dashboard.questions.open.length,
        blockers: state.dashboard.blockers.length,
        updatedAt: state.dashboard.updatedAt ?? run.startedAt,
      },
    });
  }

  const activeAgentIds = new Set(
    loaded
      .filter((item) => item.summary.streamKey.startsWith(agentPrefix) && item.summary.agentId)
      .map((item) => sanitizeId(item.summary.agentId, 64)),
  );
  const deduped = loaded.filter((item) => {
    if (item.summary.streamKey !== `ws-${cleanWs}`) return true;
    const legacyAgentId = sanitizeId(item.summary.agentId, 64);
    return !legacyAgentId || !activeAgentIds.has(legacyAgentId);
  });

  deduped.sort((a, b) => {
    const rankDiff = STATUS_RANK[a.summary.status] - STATUS_RANK[b.summary.status];
    if (rankDiff !== 0) return rankDiff;
    return Date.parse(b.summary.updatedAt) - Date.parse(a.summary.updatedAt);
  });

  return deduped;
}
