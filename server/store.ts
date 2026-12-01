import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { progressEventSchema, reduceEvents, type ProgressEvent, type ReducedState } from "../shared/model.ts";

const STATE_FOLDER = "paseo-progress-v2";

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

export function workspaceKey(canonicalDir: string, workspaceId?: string | null): string {
  const cleanId = workspaceId?.trim().replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  if (cleanId) {
    return `ws-${cleanId.slice(0, 80)}`;
  }
  const base = basename(canonicalDir).replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "workspace";
  const hash = createHash("sha256").update(canonicalDir).digest("hex").slice(0, 12);
  return `dir-${base.slice(0, 40)}-${hash}`;
}

export async function progressFilePath(
  directory: string,
  workspaceId?: string | null,
): Promise<{ root: string; file: string }> {
  const root = await canonicalDirectory(directory);
  const file = join(stateRootDir(), `${workspaceKey(root, workspaceId)}.jsonl`);
  return { root, file };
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
  await appendFile(file, `${JSON.stringify(event)}\n`, "utf8");
}

export async function loadState(
  directory: string,
  options: { workspaceId?: string | null; nowMs?: number; staleMinutes?: number } = {},
): Promise<{ exists: boolean; root: string; file: string; state: ReducedState }> {
  const { root, file } = await progressFilePath(directory, options.workspaceId);
  const { exists, events } = await readEvents(file);
  const state = reduceEvents(events, options.nowMs ?? Date.now(), options.staleMinutes ?? 20);
  return { exists, root, file, state };
}
