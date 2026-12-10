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
  type AutoOpenWorkspaceSnapshot,
} from "../shared/auto-open";
import { watchPreferencesSub } from "../shared/contracts";
import { PANEL_ID, PANEL_LOCATION } from "./pills";

const COMPACT_WIDTH_BREAKPOINT = 768;
const INITIAL_LIST_LIMIT = 200;
const UNAVAILABLE_RETRY_DELAYS_MS = [150, 500, 1500, 3000] as const;

type BufferedEvent =
  | { kind: "workspace"; workspace: AutoOpenWorkspaceSnapshot }
  | { kind: "agent"; agent: AutoOpenAgentSnapshot };

type Releasable = { release(): Promise<void> };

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

function extractEntries(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    const obj = raw as { entries?: unknown; workspaces?: unknown; agents?: unknown; items?: unknown };
    if (Array.isArray(obj.entries)) return obj.entries;
    if (Array.isArray(obj.workspaces)) return obj.workspaces;
    if (Array.isArray(obj.agents)) return obj.agents;
    if (Array.isArray(obj.items)) return obj.items;
  }
  return [];
}

function unwrapWorkspace(raw: unknown): AutoOpenWorkspaceSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const wrapped = raw as { workspace?: Record<string, unknown> } & Record<string, unknown>;
  const entry = (wrapped.workspace ?? wrapped) as Record<string, unknown>;
  if (typeof entry.id !== "string" || entry.id.length === 0) return null;
  return {
    id: entry.id,
    background: entry.background === true,
    internal: entry.internal === true,
    archivingAt: typeof entry.archivingAt === "string" ? entry.archivingAt : null,
    createdAt: typeof entry.createdAt === "string" ? entry.createdAt : null,
  };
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
    createdAt: typeof entry.createdAt === "string" ? entry.createdAt : null,
  };
}

export function openProgressPanel(client: PluginClientContext, workspaceId: string): void {
  if (typeof client.workspaceLayout === "function") {
    const layout = client.workspaceLayout(workspaceId);
    layout.open(
      { panelId: PANEL_ID },
      { placement: { type: PANEL_LOCATION }, intent: "reveal" },
    );
    layout.explorer.show();
    return;
  }
  client.openPanel(PANEL_ID, { workspaceId, location: PANEL_LOCATION });
}

export function contributeAutoOpen(client: PluginClientContext): () => void {
  let stopped = false;
  const tracker = createAutoOpenTracker({ enabled: true, startedAtMs: Date.now() });
  const layoutUnsubs = new Map<string, () => void>();
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const buffered: BufferedEvent[] = [];
  let wsSubscription: Releasable | undefined;
  let agentSubscription: Releasable | undefined;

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

  const handleWorkspaceUpsert = (workspace: AutoOpenWorkspaceSnapshot) => {
    watchWorkspaceLayout(workspace.id);
    const tabs = readWorkspaceTabs(workspace.id);
    if (tracker.onWorkspaceUpsert(workspace, tabs)) {
      revealProgress(workspace.id);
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
    const workspace = unwrapWorkspace(update.workspace);
    if (!workspace) return;
    if (!tracker.isSeeded()) {
      buffered.push({ kind: "workspace", workspace });
      return;
    }
    handleWorkspaceUpsert(workspace);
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
      const [wsRes, agentRes] = await Promise.all([
        client.paseo.workspaces.list({
          page: { limit: INITIAL_LIST_LIMIT },
          subscribe: {},
        }),
        client.paseo.agents.list({
          filter: { includeArchived: false },
          page: { limit: INITIAL_LIST_LIMIT },
          subscribe: {},
        }),
      ]);

      wsSubscription = wsRes.subscription;
      agentSubscription = agentRes.subscription;

      if (stopped) {
        void wsSubscription?.release().catch(() => {});
        void agentSubscription?.release().catch(() => {});
        return;
      }

      const workspaceIds = extractEntries(wsRes)
        .map(unwrapWorkspace)
        .filter((ws): ws is AutoOpenWorkspaceSnapshot => ws !== null)
        .map((ws) => ws.id);

      const agents = extractEntries(agentRes)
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
          handleWorkspaceUpsert(event.workspace);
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
    void wsSubscription?.release().catch(() => {});
    void agentSubscription?.release().catch(() => {});
    for (const unsub of layoutUnsubs.values()) unsub();
    layoutUnsubs.clear();
    for (const timer of retryTimers.values()) clearTimeout(timer);
    retryTimers.clear();
  };
}
