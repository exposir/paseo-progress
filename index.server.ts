import type { PluginServerContext } from "@getpaseo/plugin/server";
import { answerQuestionRpc, getAttentionRpc, getDashboardRpc, progressSettings } from "./shared/contracts";
import type { PauseReason, QuestionMode } from "./shared/model";
import { runPause, runQuestionAnswer, runResume } from "./server/engine";
import { loadState } from "./server/store";
import { attachProgressTools } from "./server/tools";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(progressSettings);
  let questionMode: QuestionMode = "work_around";
  let staleMinutes = 20;

  void settings.read().then((state) => {
    if (state.status !== "ready") return;
    questionMode = state.values.questionMode;
    staleMinutes = state.values.staleMinutes;
  });

  const unsubscribeSettings = settings.subscribe((state) => {
    if (state.status !== "ready") return;
    questionMode = state.values.questionMode;
    staleMinutes = state.values.staleMinutes;
  });

  const configReader = {
    getConfig: () => ({ questionMode, staleMinutes }),
  };

  server.handle(getDashboardRpc, async ({ workspaceId, workspaceDirectory }) => {
    const nowMs = Date.now();
    const { exists, root, file, state } = await loadState(workspaceDirectory, {
      workspaceId,
      nowMs,
      staleMinutes,
    });
    return {
      configured: exists && state.dashboard.run !== null,
      root,
      file,
      serverNowMs: nowMs,
      staleMinutes,
      questionMode,
      dashboard: state.dashboard,
    };
  });

  server.handle(getAttentionRpc, async ({ workspaceId, workspaceDirectory }) => {
    const nowMs = Date.now();
    const { exists, state } = await loadState(workspaceDirectory, {
      workspaceId,
      nowMs,
      staleMinutes,
    });
    const { run, progress, questions, blockers } = state.dashboard;
    return {
      configured: exists && run !== null,
      active: Boolean(run && !run.finishedAt),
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
    async ({ workspaceId, workspaceDirectory, questionId, choice, words, agentId }, { paseo }) => {
      const res = await runQuestionAnswer(
        { cwd: workspaceDirectory, workspaceId, questionMode, staleMinutes },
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

  server.addHook("agent.turn.before", async ({ agent }) => {
    if (!isForegroundAgent(agent)) return;
    await runResume({
      cwd: agent.cwd,
      workspaceId: agent.workspaceId ?? undefined,
      agentId: agent.id,
      questionMode,
      staleMinutes,
    });
  });

  server.addHook("agent.turn.after", async ({ agent, outcome }) => {
    if (!isForegroundAgent(agent)) return;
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
