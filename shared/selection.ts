import type { WorkspaceStreamSummary } from "./contracts.ts";

export const AGENT_ID_META_KEY = "progress.agentId";

export interface StreamSelectionInput {
  streams: readonly WorkspaceStreamSummary[];
  /** Last non-null focused Paseo agentId inside this workspace. */
  focusedAgentId: string | null;
  /** True while an agent composer in this workspace currently holds focus. */
  agentHasLiveFocus?: boolean;
  /** Stream explicitly clicked by the user in the switcher bar (cleared when focusedAgentId changes). */
  manualStreamKey: string | null;
}

export type StreamSelectionResult =
  | { kind: "stream"; streamKey: string }
  | { kind: "empty_for_agent"; agentId: string }
  | { kind: "empty" };

export function extractFocusedAgentId(
  composers: readonly { context: string; agent: { metadata: Readonly<Record<string, unknown>> } }[],
): string | null {
  const first = composers[0];
  if (!first || first.context !== "agent") return null;
  const value = first.agent.metadata[AGENT_ID_META_KEY];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Resolves which progress stream to display as the user switches agent/terminal tabs or clicks switcher chips. */
export function resolveSelectedStream(input: StreamSelectionInput): StreamSelectionResult {
  const { streams, focusedAgentId, agentHasLiveFocus = true, manualStreamKey } = input;
  if (manualStreamKey) {
    const manual = streams.find((s) => s.streamKey === manualStreamKey);
    if (manual) return { kind: "stream", streamKey: manual.streamKey };
  }
  if (!agentHasLiveFocus) {
    const liveTerminal = streams.find((s) => s.agentId?.startsWith("term-") && s.status === "running");
    if (liveTerminal) return { kind: "stream", streamKey: liveTerminal.streamKey };
  }
  if (focusedAgentId) {
    const matched =
      streams.find((s) => s.agentId === focusedAgentId && s.streamKey.includes("__agt-")) ??
      streams.find((s) => s.agentId === focusedAgentId);
    if (matched) return { kind: "stream", streamKey: matched.streamKey };
    return { kind: "empty_for_agent", agentId: focusedAgentId };
  }
  if (streams.length > 0) {
    return { kind: "stream", streamKey: streams[0].streamKey };
  }
  return { kind: "empty" };
}
