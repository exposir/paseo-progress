import type { PluginButtonRegistration, PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { getAttentionRpc } from "../shared/contracts";
import { formatDuration } from "../shared/format";

export const PANEL_ID = "progress";
export const PANEL_LOCATION = "explorer" as const;

const POLL_MS = 5000;

interface WorkspaceEntry {
  id: string;
  directory: string;
}

interface AgentEntry {
  id: string;
  workspaceId?: string | null;
}

interface AttentionSnapshot {
  configured: boolean;
  active: boolean;
  doneCount: number;
  activeCount: number;
  elapsedMs: number;
  openQuestions: number;
  blockers: number;
}

export function contributePills(client: PluginClientContext): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const workspaces = new Map<string, WorkspaceEntry>();
  let agents: AgentEntry[] = [];
  const snapshots = new Map<string, AttentionSnapshot>();
  const pills = new Map<string, { workspaceId: string; label: string; icon: string; reg: PluginButtonRegistration }>();

  const openProgress = (workspaceId: string) => {
    if (typeof client.workspaceLayout === "function") {
      client.workspaceLayout(workspaceId).open(
        { panelId: PANEL_ID },
        { placement: { type: PANEL_LOCATION }, intent: "reveal" },
      );
      return;
    }
    client.openPanel(PANEL_ID, { workspaceId, location: PANEL_LOCATION });
  };

  const computePill = (snap: AttentionSnapshot | undefined): { label: string; icon: string; title: string } | null => {
    if (!snap?.configured) return null;
    if (snap.openQuestions > 0 || snap.blockers > 0) {
      const parts: string[] = [];
      if (snap.openQuestions > 0) parts.push(`${snap.openQuestions}Q`);
      if (snap.blockers > 0) parts.push(`${snap.blockers} blocked`);
      return {
        label: parts.join(" · "),
        icon: snap.blockers > 0 ? "OctagonAlert" : "MessageCircleQuestion",
        title: "Open Progress",
      };
    }
    if (snap.active) {
      const dur = formatDuration(snap.elapsedMs, "en", false);
      return {
        label: `${snap.doneCount}/${snap.activeCount} · ${dur}`,
        icon: "ListChecks",
        title: "Open Progress",
      };
    }
    if (Platform.OS !== "web") {
      return {
        label: `${snap.doneCount}/${snap.activeCount}`,
        icon: "ListChecks",
        title: "Open Progress",
      };
    }
    return null;
  };

  const renderPills = () => {
    if (stopped) return;
    const seen = new Set<string>();
    for (const agent of agents) {
      const wsId = agent.workspaceId;
      if (!wsId) continue;
      const spec = computePill(snapshots.get(agent.id));
      if (!spec) continue;
      seen.add(agent.id);
      const existing = pills.get(agent.id);
      if (existing && existing.workspaceId !== wsId) {
        existing.reg.remove();
        pills.delete(agent.id);
      }
      const cur = pills.get(agent.id);
      if (!cur) {
        const reg = client.addComposerPill({
          id: "progress-pill",
          workspaceId: wsId,
          agentId: agent.id,
          button: {
            title: spec.title,
            icon: spec.icon,
            label: spec.label,
            behavior: { kind: "action", onPress: () => openProgress(wsId) },
          },
        });
        pills.set(agent.id, { workspaceId: wsId, label: spec.label, icon: spec.icon, reg });
      } else if (cur.label !== spec.label || cur.icon !== spec.icon) {
        cur.reg.update({ label: spec.label, icon: spec.icon, title: spec.title });
        cur.label = spec.label;
        cur.icon = spec.icon;
      }
    }
    for (const [agentId, entry] of pills) {
      if (!seen.has(agentId)) {
        entry.reg.remove();
        pills.delete(agentId);
      }
    }
  };

  const pollOnce = async () => {
    if (stopped) return;
    try {
      const [wsList, agentList] = await Promise.all([
        client.paseo.workspaces.list(),
        client.paseo.agents.list({ filter: { includeArchived: false } }),
      ]);
      if (stopped) return;

      workspaces.clear();
      const wsArray = Array.isArray(wsList) ? wsList : [];
      for (const raw of wsArray) {
        const item = raw as { id?: string; workspaceDirectory?: string; projectRootPath?: string };
        const dir = item.workspaceDirectory ?? item.projectRootPath;
        if (item.id && dir) workspaces.set(item.id, { id: item.id, directory: dir });
      }

      const rawAgents = Array.isArray(agentList) ? agentList : [];
      agents = rawAgents.map((entry) => {
        const wrapped = entry as { agent?: AgentEntry } & AgentEntry;
        return wrapped.agent ?? wrapped;
      });

      const activeAgents = agents.filter((a): a is { id: string; workspaceId: string } =>
        Boolean(a.workspaceId && workspaces.has(a.workspaceId)),
      );

      await Promise.all(
        activeAgents.map(async (agent) => {
          const ws = workspaces.get(agent.workspaceId);
          if (!ws) return;
          try {
            const res = await client.rpc(getAttentionRpc, {
              workspaceId: agent.workspaceId,
              workspaceDirectory: ws.directory,
              agentId: agent.id,
            });
            if (!stopped) snapshots.set(agent.id, res);
          } catch {
            // Retry on next poll.
          }
        }),
      );
      renderPills();
    } catch {
      // Retry on next poll.
    } finally {
      if (!stopped) timer = setTimeout(() => void pollOnce(), POLL_MS);
    }
  };

  void pollOnce();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    for (const entry of pills.values()) entry.reg.remove();
    pills.clear();
  };
}
