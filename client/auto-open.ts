import {
  type PluginClientContext,
  type PluginLayoutTab,
  PluginWorkspaceUnavailableError,
} from "@getpaseo/plugin/client";
import { Dimensions, Platform } from "react-native";
import {
  createAutoOpenTracker,
  type AutoOpenAgentSnapshot,
  type AutoOpenTabSnapshot,
} from "../shared/auto-open";
import { watchPreferencesSub } from "../shared/contracts";
import { PANEL_ID, PANEL_LOCATION } from "./pills";

const COMPACT_WIDTH_BREAKPOINT = 768;
const UNAVAILABLE_RETRY_DELAYS_MS = [150, 500, 1500] as const;

type BufferedEvent =
  | { kind: "workspace"; workspaceId: string }
  | { kind: "agent"; agent: AutoOpenAgentSnapshot };

function isDesktopWide(): boolean {
  if (Platform.OS !== "web") return false;
  return Dimensions.get("window").width >= COMPACT_WIDTH_BREAKPOINT;
}

function toTabSnapshots(tabs: readonly PluginLayoutTab[]): AutoOpenTabSnapshot[] {
  return tabs.map((tab) => ({
    id: tab.id,
    panelId: tab.panelId,
    params: tab.params,
  }));
}

function unwrapAgent(raw: unknown): AutoOpenAgentSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const wrapped = raw as { agent?: Record<string, unknown> } & Record<string, unknown>;
  const entry = (wrapped.agent ?? wrapped) as Record<string, unknown>;
  if (typeof entry.id !== "string" || entry.id.length === 0) return null;
  return {
    id: entry.id,
    workspaceId: typeof entry.workspaceId === "string" ? entry.workspaceId : null,
    background: entry.background === true,
    parentAgentId: typeof entry.parentAgentId === "string" ? entry.parentAgentId : null,
    archivedAt: typeof entry.archivedAt === "string" ? entry.archivedAt : null,
  };
}

function extractWorkspaceId(raw: unknown): string | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as { id?: unknown };
  return typeof entry.id === "string" && entry.id.length > 0 ? entry.id : null;
}

export function openProgressPanel(client: PluginClientContext, workspaceId: string): void {
  if (typeof client.workspaceLayout === "function") {
    client.workspaceLayout(workspaceId).open(
      { panelId: PANEL_ID },
      { placement: { type: PANEL_LOCATION }, intent: "reveal" },
    );
    return;
  }
  client.openPanel(PANEL_ID, { workspaceId, location: PANEL_LOCATION });
}

export function contributeAutoOpen(client: PluginClientContext): () => void {
  let stopped = false;
  const tracker = createAutoOpenTracker({ enabled: true });
  const layoutUnsubs = new Map<string, () => void>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const buffered: BufferedEvent[] = [];

  const clearRetry = (workspaceId: string) => {
    const timer = retryTimers.get(workspaceId);
    if (timer) {
      clearTimeout(timer);
      retryTimers.delete(workspaceId);
    }
  };

  const revealProgress = (workspaceId: string, attempt = 0) => {
    if (stopped || !tracker.isEnabled() || !isDesktopWide()) return;
    clearRetry(workspaceId);
    try {
      openProgressPanel(client, workspaceId);
    } catch (error) {
      const unavailable =
        error instanceof PluginWorkspaceUnavailableError ||
        (error instanceof Error && error.name === "PluginWorkspaceUnavailableError");
      if (unavailable && attempt < UNAVAILABLE_RETRY_DELAYS_MS.length) {
        const delay = UNAVAILABLE_RETRY_DELAYS_MS[attempt];
        const timer = setTimeout(() => {
          retryTimers.delete(workspaceId);
          revealProgress(workspaceId, attempt + 1);
        }, delay);
        retryTimers.set(workspaceId, timer);
      }
    }
  };

  const readWorkspaceTabs = (workspaceId: string): AutoOpenTabSnapshot[] => {
    if (typeof client.workspaceLayout !== "function") return [];
    try {
      return toTabSnapshots(client.workspaceLayout(workspaceId).get().tabs);
    } catch {
      return [];
    }
  };

  const watchWorkspaceLayout = (workspaceId: string) => {
    if (stopped || !workspaceId || layoutUnsubs.has(workspaceId)) return;
    if (typeof client.workspaceLayout !== "function") return;

    const layout = client.workspaceLayout(workspaceId);
    const unsubscribe = layout.subscribe(() => {
      if (stopped || !tracker.isSeeded()) return;
      const tabs = toTabSnapshots(layout.get().tabs);
      if (tracker.onWorkspaceTabsChanged(workspaceId, tabs)) {
        revealProgress(workspaceId);
      }
    });
    layoutUnsubs.set(workspaceId, unsubscribe);
  };

  const handleWorkspaceUpsert = (workspaceId: string) => {
    watchWorkspaceLayout(workspaceId);
    const tabs = readWorkspaceTabs(workspaceId);
    if (tracker.onWorkspaceUpsert(workspaceId, tabs)) {
      revealProgress(workspaceId);
    }
  };

  const handleAgentUpsert = (agent: AutoOpenAgentSnapshot) => {
    if (agent.workspaceId) {
      watchWorkspaceLayout(agent.workspaceId);
    }
    if (tracker.onAgentUpsert(agent) && agent.workspaceId) {
      revealProgress(agent.workspaceId);
    }
  };

  const stopPrefSub =
    typeof client.subscribe === "function"
      ? client.subscribe(watchPreferencesSub, {}, (event) => {
          if (stopped) return;
          tracker.setEnabled(event.autoOpenOnNewSession);
        })
      : undefined;

  const stopWorkspaceSub = client.paseo.workspaces.subscribe((update) => {
    if (stopped) return;
    if (update.kind === "remove") {
      const unsub = layoutUnsubs.get(update.id);
      if (unsub) {
        unsub();
        layoutUnsubs.delete(update.id);
      }
      clearRetry(update.id);
      return;
    }
    const workspaceId = extractWorkspaceId(update.workspace);
    if (!workspaceId) return;
    if (!tracker.isSeeded()) {
      buffered.push({ kind: "workspace", workspaceId });
      return;
    }
    handleWorkspaceUpsert(workspaceId);
  });

  const stopAgentSub = client.paseo.agents.subscribe((update) => {
    if (stopped || update.kind !== "upsert") return;
    const agent = unwrapAgent(update.agent);
    if (!agent) return;
    if (!tracker.isSeeded()) {
      buffered.push({ kind: "agent", agent });
      return;
    }
    handleAgentUpsert(agent);
  });

  const initialize = async () => {
    try {
      const [wsList, agentList] = await Promise.all([
        client.paseo.workspaces.list(),
        client.paseo.agents.list({ filter: { includeArchived: false } }),
      ]);
      if (stopped) return;

      const workspaceIds = (Array.isArray(wsList) ? wsList : [])
        .map(extractWorkspaceId)
        .filter((id): id is string => id !== null);

      const agents = (Array.isArray(agentList) ? agentList : [])
        .map(unwrapAgent)
        .filter((agent): agent is AutoOpenAgentSnapshot => agent !== null);

      const tabsByWorkspace = new Map<string, AutoOpenTabSnapshot[]>();
      for (const workspaceId of workspaceIds) {
        tabsByWorkspace.set(workspaceId, readWorkspaceTabs(workspaceId));
      }

      tracker.seed({ workspaceIds, agents, tabsByWorkspace });
      for (const workspaceId of workspaceIds) {
        watchWorkspaceLayout(workspaceId);
      }

      const pending = buffered.splice(0, buffered.length);
      for (const event of pending) {
        if (stopped) return;
        if (event.kind === "workspace") {
          handleWorkspaceUpsert(event.workspaceId);
        } else {
          handleAgentUpsert(event.agent);
        }
      }
    } catch {
      if (!stopped) {
        tracker.seed({ workspaceIds: [], agents: [] });
        buffered.length = 0;
      }
    }
  };

  void initialize();

  return () => {
    stopped = true;
    stopWorkspaceSub();
    stopAgentSub();
    stopPrefSub?.();
    for (const unsub of layoutUnsubs.values()) unsub();
    layoutUnsubs.clear();
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
  };
}
