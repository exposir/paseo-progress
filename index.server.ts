import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  answerQuestionRpc,
  getAttentionRpc,
  getDashboardRpc,
  progressSettings,
  watchPreferencesSub,
} from "./shared/contracts";
import { reduceEvents, type PauseReason, type QuestionMode } from "./shared/model";
import { resolveSelectedStream } from "./shared/selection";
import { runPause, runQuestionAnswer, runResume } from "./server/engine";
import { canonicalDirectory, listWorkspaceStreams, loadState, progressFilePath } from "./server/store";
import { attachProgressTools, stampAgentId } from "./server/tools";
import { countLiveBackgroundWork, shouldPauseAfterTurn } from "./server/turn-policy";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(progressSettings);
  let questionMode: QuestionMode = "work_around";
  let staleMinutes = 20;
  let autoOpenOnNewSession = true;

  void settings.read().then((state) => {
    if (state.status !== "ready") return;
    questionMode = state.values.questionMode;
    staleMinutes = state.values.staleMinutes;
    autoOpenOnNewSession = state.values.autoOpenOnNewSession;
  });

  const unsubscribeSettings = settings.subscribe((state) => {
    if (state.status !== "ready") return;
    questionMode = state.values.questionMode;
    staleMinutes = state.values.staleMinutes;
    autoOpenOnNewSession = state.values.autoOpenOnNewSession;
  });

  server.handle(watchPreferencesSub, (_input, { push, signal }) => {
    void push({ autoOpenOnNewSession });
    void settings.read().then((state) => {
      if (state.status !== "ready" || signal.aborted) return;
      autoOpenOnNewSession = state.values.autoOpenOnNewSession;
      void push({ autoOpenOnNewSession });
    });
    const unsub = settings.subscribe((state) => {
      if (state.status !== "ready" || signal.aborted) return;
      void push({ autoOpenOnNewSession: state.values.autoOpenOnNewSession });
    });
    signal.addEventListener(
      "abort",
      () => {
        void unsub();
      },
      { once: true },
    );
  });

  const configReader = {
    getConfig: () => ({ questionMode, staleMinutes }),
  };

  const sweptWorkspaces = new Set<string>();

  server.handle(
    getDashboardRpc,
    async ({ workspaceId, workspaceDirectory, streamKey, focusedAgentId, agentHasLiveFocus }, { paseo }) => {
    const nowMs = Date.now();
    if (!sweptWorkspaces.has(workspaceId)) {
      sweptWorkspaces.add(workspaceId);
      void paseo.agents
        .list({ filter: { includeArchived: false } })
        .then((res) => {
          const list = Array.isArray(res) ? res : (res as { agents?: unknown[]; items?: unknown[] }).agents ?? [];
          for (const raw of list) {
            const wrapped = raw as { agent?: { id?: string; workspaceId?: string | null; metadata?: Record<string, unknown> } };
            const agt = wrapped.agent ?? (raw as { id?: string; workspaceId?: string | null; metadata?: Record<string, unknown> });
            if (agt?.id && agt.workspaceId === workspaceId) {
              stampAgentId(paseo, agt.id, agt.metadata);
            }
          }
        })
        .catch(() => {
          sweptWorkspaces.delete(workspaceId);
        });
    }

    const root = await canonicalDirectory(workspaceDirectory);
    const streams = await listWorkspaceStreams(workspaceDirectory, workspaceId, { nowMs, staleMinutes });
    const summaries = streams.map((s) => s.summary);
    const selection = resolveSelectedStream({
      streams: summaries,
      focusedAgentId: focusedAgentId ?? null,
      agentHasLiveFocus: agentHasLiveFocus ?? false,
      manualStreamKey: streamKey ?? null,
    });

    if (selection.kind !== "stream") {
      const fallback = await progressFilePath(workspaceDirectory, workspaceId, focusedAgentId);
      return {
        configured: false,
        root,
        file: fallback.file,
        selectedStreamKey: null,
        streams: summaries,
        serverNowMs: nowMs,
        staleMinutes,
        questionMode,
        dashboard: reduceEvents([], nowMs, staleMinutes).dashboard,
      };
    }

    const selected = streams.find((s) => s.summary.streamKey === selection.streamKey) ?? streams[0];
    return {
      configured: true,
      root,
      file: selected.file,
      selectedStreamKey: selected.summary.streamKey,
      streams: summaries,
      serverNowMs: nowMs,
      staleMinutes,
      questionMode,
      dashboard: selected.state.dashboard,
    };
  });

  server.handle(getAttentionRpc, async ({ workspaceId, workspaceDirectory, agentId }) => {
    const nowMs = Date.now();
    let loaded = await loadState(workspaceDirectory, {
      workspaceId,
      agentId,
      nowMs,
      staleMinutes,
    });
    if ((!loaded.exists || !loaded.state.dashboard.run) && agentId) {
      loaded = await loadState(workspaceDirectory, {
        workspaceId,
        nowMs,
        staleMinutes,
      });
    }
    const { run, progress, questions, blockers } = loaded.state.dashboard;
    return {
      configured: loaded.exists && run !== null,
      active: Boolean(run && !run.finishedAt && run.activeSince),
      doneCount: progress.doneCount,
      activeCount: progress.activeCount,
      elapsedMs: progress.elapsedMs,
      openQuestions: questions.open.length,
      blockers: blockers.length,
      serverNowMs: nowMs,
    };
  });

  server.handle(
    answerQuestionRpc,
    async ({ workspaceId, workspaceDirectory, streamKey, questionId, choice, words, agentId }, { paseo }) => {
      const res = await runQuestionAnswer(
        { cwd: workspaceDirectory, workspaceId, agentId, streamKey, questionMode, staleMinutes },
        { id: questionId, choice, words },
      );
      let sentToAgent = false;
      if (res.ok && agentId) {
        try {
          const message = words?.trim()
            ? `${questionId} ${choice.trim()}: ${words.trim()}`
            : `${questionId} ${choice.trim()}`;
          await paseo.agents.ref(agentId).send(message);
          sentToAgent = true;
        } catch {
          sentToAgent = false;
        }
      }
      return { recorded: res.ok, sentToAgent };
    },
  );

  attachProgressTools(server, configReader);

  const isForegroundAgent = (agent: { background: boolean; parentAgentId: string | null }) =>
    !agent.background && !agent.parentAgentId;

  server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
    if (!isForegroundAgent(agent)) return;
    stampAgentId(paseo, agent.id, agent.metadata);
    await runResume({
      cwd: agent.cwd,
      workspaceId: agent.workspaceId ?? undefined,
      agentId: agent.id,
      questionMode,
      staleMinutes,
    });
  });

  server.addHook("agent.turn.after", async ({ agent, outcome }, { paseo }) => {
    if (!isForegroundAgent(agent)) return;
    const liveBackgroundWork =
      outcome.kind === "completed" ? await countLiveBackgroundWork(paseo, agent.id) : 0;
    if (!shouldPauseAfterTurn(outcome, liveBackgroundWork)) return;
    const reason: PauseReason =
      outcome.kind === "canceled" ? "canceled" : outcome.kind === "failed" ? "failed" : "idle";
    await runPause(
      {
        cwd: agent.cwd,
        workspaceId: agent.workspaceId ?? undefined,
        agentId: agent.id,
        questionMode,
        staleMinutes,
      },
      reason,
    );
  });

  server.addHook("agent.close.after", async ({ agent }) => {
    if (!isForegroundAgent(agent)) return;
    await runPause(
      {
        cwd: agent.cwd,
        workspaceId: agent.workspaceId ?? undefined,
        agentId: agent.id,
        questionMode,
        staleMinutes,
      },
      "closed",
    );
  });

  server.addHook("agent.archive.after", async ({ agent }) => {
    if (!isForegroundAgent(agent)) return;
    await runPause(
      {
        cwd: agent.cwd,
        workspaceId: agent.workspaceId ?? undefined,
        agentId: agent.id,
        questionMode,
        staleMinutes,
      },
      "closed",
    );
  });

  return () => {
    unsubscribeSettings();
  };
}
