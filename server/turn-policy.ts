import type { PaseoApi } from "@getpaseo/client";
import type { PluginTurnOutcome } from "@getpaseo/plugin/server";

/**
 * A completed turn may leave background shells or monitors running (for example a
 * peer `--wait` task). Paseo keeps such an agent in the running state through
 * `backgroundWork`, so pausing the run clock on turn end would show "已暂停"
 * while the work is still progressing.
 */
export function shouldPauseAfterTurn(outcome: PluginTurnOutcome, liveBackgroundWork: number): boolean {
  if (outcome.kind !== "completed") return true;
  return liveBackgroundWork <= 0;
}

/** Reads the agent's live background work once; unknown/old hosts count as none. */
export async function countLiveBackgroundWork(paseo: PaseoApi, agentId: string): Promise<number> {
  try {
    const items = await paseo.agents.ref(agentId).backgroundWork.list({ timeout: 2_000 });
    return items.length;
  } catch {
    return 0;
  }
}
