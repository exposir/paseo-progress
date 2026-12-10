export interface AutoOpenWorkspaceSnapshot {
  readonly id: string;
  readonly background?: boolean;
  readonly internal?: boolean;
  readonly archivingAt?: string | null;
  readonly createdAt?: string | null;
}

export interface AutoOpenAgentSnapshot {
  readonly id: string;
  readonly workspaceId?: string | null;
  readonly background?: boolean;
  readonly parentAgentId?: string | null;
  readonly archivedAt?: string | null;
  readonly createdAt?: string | null;
}

export interface AutoOpenTabSnapshot {
  readonly id: string;
  readonly panelId: string;
  readonly params: Readonly<Record<string, string | number | undefined>>;
}

export interface AutoOpenSeedInput {
  readonly workspaceIds: readonly string[];
  readonly agents: readonly AutoOpenAgentSnapshot[];
  readonly tabsByWorkspace?: ReadonlyMap<string, readonly AutoOpenTabSnapshot[]>;
}

const DRAFT_PANEL_ID = "paseo/draft";
const AGENT_PANEL_ID = "paseo/agent";
const NEW_TAB_PANEL_ID = "paseo/new_tab";
const CLOCK_SKEW_GRACE_MS = 10_000;

function extractTabAgentId(tab: AutoOpenTabSnapshot): string | null {
  return typeof tab.params.agentId === "string" && tab.params.agentId.length > 0
    ? tab.params.agentId
    : null;
}

function isForegroundAgent(agent: AutoOpenAgentSnapshot): boolean {
  return !agent.background && !agent.parentAgentId && !agent.archivedAt;
}

function isForegroundWorkspace(workspace: AutoOpenWorkspaceSnapshot): boolean {
  return !workspace.background && !workspace.internal && !workspace.archivingAt;
}

function isPredatingStart(createdAt: string | null | undefined, startedAtMs: number): boolean {
  if (!createdAt) return false;
  const parsed = Date.parse(createdAt);
  if (!Number.isFinite(parsed)) return false;
  return parsed < startedAtMs - CLOCK_SKEW_GRACE_MS;
}

export interface AutoOpenTracker {
  isSeeded(): boolean;
  isEnabled(): boolean;
  setEnabled(enabled: boolean): void;
  seed(input: AutoOpenSeedInput): void;
  onWorkspaceUpsert(
    workspace: string | AutoOpenWorkspaceSnapshot,
    currentTabs?: readonly AutoOpenTabSnapshot[],
  ): boolean;
  onWorkspaceTabsChanged(workspaceId: string, currentTabs: readonly AutoOpenTabSnapshot[]): boolean;
  onAgentUpsert(agent: AutoOpenAgentSnapshot): boolean;
}

export function createAutoOpenTracker(initial?: { enabled?: boolean; startedAtMs?: number }): AutoOpenTracker {
  let enabled = initial?.enabled ?? true;
  const startedAtMs = initial?.startedAtMs ?? Date.now();
  let seeded = false;

  const seenWorkspaces = new Set<string>();
  const seenAgents = new Set<string>();
  const tabKindByWorkspace = new Map<string, Map<string, string>>();
  const handledTabsByWorkspace = new Map<string, Set<string>>();

  const ensureWorkspaceTabs = (workspaceId: string) => {
    let tabKinds = tabKindByWorkspace.get(workspaceId);
    if (!tabKinds) {
      tabKinds = new Map<string, string>();
      tabKindByWorkspace.set(workspaceId, tabKinds);
    }
    let handledTabs = handledTabsByWorkspace.get(workspaceId);
    if (!handledTabs) {
      handledTabs = new Set<string>();
      handledTabsByWorkspace.set(workspaceId, handledTabs);
    }
    return { tabKinds, handledTabs };
  };

  const recordBaselineTabs = (workspaceId: string, tabs: readonly AutoOpenTabSnapshot[]) => {
    const { tabKinds, handledTabs } = ensureWorkspaceTabs(workspaceId);
    tabKinds.clear();
    handledTabs.clear();
    for (const tab of tabs) {
      tabKinds.set(tab.id, tab.panelId);
      if (tab.panelId === DRAFT_PANEL_ID || tab.panelId === AGENT_PANEL_ID) {
        handledTabs.add(tab.id);
      }
      if (tab.panelId === AGENT_PANEL_ID) {
        const agentId = extractTabAgentId(tab);
        if (agentId) seenAgents.add(agentId);
      }
    }
  };

  const hasHandledLiveDraft = (workspaceId: string): boolean => {
    const tabKinds = tabKindByWorkspace.get(workspaceId);
    const handledTabs = handledTabsByWorkspace.get(workspaceId);
    if (!tabKinds || !handledTabs) return false;
    for (const [tabId, panelId] of tabKinds) {
      if (panelId === DRAFT_PANEL_ID && handledTabs.has(tabId)) {
        return true;
      }
    }
    return false;
  };

  return {
    isSeeded: () => seeded,
    isEnabled: () => enabled,
    setEnabled(next: boolean) {
      enabled = next;
    },

    seed(input: AutoOpenSeedInput) {
      for (const workspaceId of input.workspaceIds) {
        if (workspaceId) seenWorkspaces.add(workspaceId);
      }
      for (const agent of input.agents) {
        if (agent.id) seenAgents.add(agent.id);
      }
      if (input.tabsByWorkspace) {
        for (const [workspaceId, tabs] of input.tabsByWorkspace) {
          if (workspaceId) {
            seenWorkspaces.add(workspaceId);
            recordBaselineTabs(workspaceId, tabs);
          }
        }
      }
      seeded = true;
    },

    onWorkspaceUpsert(
      workspaceInput: string | AutoOpenWorkspaceSnapshot,
      currentTabs?: readonly AutoOpenTabSnapshot[],
    ): boolean {
      const workspace: AutoOpenWorkspaceSnapshot =
        typeof workspaceInput === "string" ? { id: workspaceInput } : workspaceInput;
      if (!seeded || !workspace.id) return false;
      if (seenWorkspaces.has(workspace.id)) return false;
      seenWorkspaces.add(workspace.id);
      if (currentTabs) {
        recordBaselineTabs(workspace.id, currentTabs);
      }
      if (!isForegroundWorkspace(workspace) || isPredatingStart(workspace.createdAt, startedAtMs)) {
        return false;
      }
      return enabled;
    },

    onWorkspaceTabsChanged(workspaceId: string, currentTabs: readonly AutoOpenTabSnapshot[]): boolean {
      if (!seeded || !workspaceId) return false;
      seenWorkspaces.add(workspaceId);

      const { tabKinds, handledTabs } = ensureWorkspaceTabs(workspaceId);
      const liveIds = new Set<string>();
      let shouldOpen = false;

      for (const tab of currentTabs) {
        liveIds.add(tab.id);
        const prevKind = tabKinds.get(tab.id);
        tabKinds.set(tab.id, tab.panelId);

        if (tab.panelId === DRAFT_PANEL_ID) {
          if (!handledTabs.has(tab.id)) {
            handledTabs.add(tab.id);
            shouldOpen = true;
          }
          continue;
        }

        if (tab.panelId === AGENT_PANEL_ID) {
          const agentId = extractTabAgentId(tab);
          if (handledTabs.has(tab.id)) {
            if (agentId) seenAgents.add(agentId);
            continue;
          }
          handledTabs.add(tab.id);
          if (prevKind === undefined || prevKind === NEW_TAB_PANEL_ID) {
            if (agentId && !seenAgents.has(agentId)) {
              seenAgents.add(agentId);
              shouldOpen = true;
            }
          }
        }
      }

      for (const tabId of Array.from(tabKinds.keys())) {
        if (!liveIds.has(tabId)) {
          tabKinds.delete(tabId);
          handledTabs.delete(tabId);
        }
      }

      return enabled && shouldOpen;
    },

    onAgentUpsert(agent: AutoOpenAgentSnapshot): boolean {
      if (!seeded || !agent.id) return false;
      if (seenAgents.has(agent.id)) return false;

      if (!agent.workspaceId || !isForegroundAgent(agent) || isPredatingStart(agent.createdAt, startedAtMs)) {
        seenAgents.add(agent.id);
        return false;
      }

      if (hasHandledLiveDraft(agent.workspaceId)) {
        return false;
      }

      seenAgents.add(agent.id);
      return enabled;
    },
  };
}
