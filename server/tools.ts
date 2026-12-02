import {
  defineAgentTool,
  type AgentToolContext,
  type AgentToolDefinition,
  type AgentToolResult,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  deliverableKindSchema,
  fileRefSchema,
  questionOptionSchema,
  ticketStatusSchema,
  type QuestionMode,
} from "../shared/model.ts";
import { AGENT_ID_META_KEY } from "../shared/selection.ts";
import {
  runActivityAdd,
  runCommandArgs,
  runDeliverableAdd,
  runFinish,
  runQuestionAnswer,
  runQuestionAsk,
  runShow,
  runStart,
  runTickerSet,
  runTicketAdd,
  runTicketUpdate,
  type ActionResult,
  type ExecutionContext,
} from "./engine.ts";

export interface RuntimeConfigReader {
  getConfig(): { questionMode: QuestionMode; staleMinutes: number };
}

function toResult(res: ActionResult): AgentToolResult {
  return { text: res.text, isError: !res.ok };
}

function execCtx(context: AgentToolContext, config: RuntimeConfigReader): ExecutionContext {
  const { questionMode, staleMinutes } = config.getConfig();
  return {
    cwd: context.agent.cwd,
    workspaceId: context.agent.workspaceId ?? undefined,
    agentId: context.agent.id,
    questionMode,
    staleMinutes,
  };
}

export function buildProgressTools(config: RuntimeConfigReader): AgentToolDefinition[] {
  return [
    defineAgentTool({
      name: "progress_show",
      title: "Progress: Show",
      description: "Show the current Paseo Progress dashboard for this workspace (real elapsed durations, no fake estimates).",
      input: z.object({}),
      execute: async (_input, ctx) => toResult(await runShow(execCtx(ctx, config))),
    }),
    defineAgentTool({
      name: "progress_start",
      title: "Progress: Start run",
      description:
        "Start a new progress run and declare its ordered steps up front via `steps` (Step 1 starts immediately as working; remaining steps queue as not_started). Group work executed together in the same turn/batch into a single step—only one step runs at a time.",
      input: z.object({
        title: z.string().min(1),
        subtitle: z.string().optional(),
        itemLabel: z.string().optional().describe('Label for items, e.g. "Step" or "Ticket" (default "Step")'),
        steps: z
          .array(z.string().min(1))
          .optional()
          .describe("Ordered step titles to initialize immediately (first starts working at t=0, rest queued as not_started)."),
      }),
      execute: async (input, ctx) => toResult(await runStart(execCtx(ctx, config), input)),
    }),
    defineAgentTool({
      name: "progress_ticket_add",
      title: "Progress: Add step",
      description:
        "Add a newly discovered step to an active run (prefer passing `steps` to `progress_start` up front). Only one step runs at a time: if another step is already working, newly added steps queue as not_started—combine work performed together into the active step instead of splitting it.",
      input: z.object({
        title: z.string().min(1),
        estimateMinutes: z.number().int().optional().describe("Optional compatibility field; ignored (real elapsed time is tracked instead)"),
        status: ticketStatusSchema.optional(),
        stage: z.string().optional(),
        note: z.string().optional(),
        waitsFor: z.string().optional(),
        source: z.string().optional(),
      }),
      execute: async (input, ctx) => toResult(await runTicketAdd(execCtx(ctx, config), input)),
    }),
    defineAgentTool({
      name: "progress_ticket_update",
      title: "Progress: Update step",
      description:
        "Update a step's status, stage, title, note, or self-reported job progress. When marking a step done/skipped, set `startNext: true` to start the next queued step in the same call. Switching `working` to another step pauses the previous active step back to not_started while preserving its elapsed time.",
      input: z.object({
        id: z.string().min(1).describe("Step ID like T01"),
        status: ticketStatusSchema.optional(),
        stage: z.string().optional(),
        title: z.string().optional(),
        estimateMinutes: z.number().int().optional().describe("Optional compatibility field; ignored"),
        note: z.string().optional(),
        waitsFor: z.string().optional(),
        source: z.string().optional(),
        progress: z.union([z.number(), z.string()]).optional(),
        eta: z.string().optional(),
        detail: z.string().optional(),
        startNext: z.boolean().optional().describe("When status is done/skipped, immediately start the next not_started step."),
      }),
      execute: async (input, ctx) => toResult(await runTicketUpdate(execCtx(ctx, config), input)),
    }),
    defineAgentTool({
      name: "progress_question_ask",
      title: "Progress: Ask question",
      description: "Post a decision question with lettered options and a recommendation to the Progress panel.",
      input: z.object({
        title: z.string().min(1),
        question: z.string().min(1),
        options: z.array(questionOptionSchema).min(1),
        recommend: z.string().min(1),
        big: z.string().optional(),
        background: z.string().optional(),
        files: z.array(fileRefSchema).optional(),
        ticket: z.string().optional(),
      }),
      execute: async (input, ctx) => toResult(await runQuestionAsk(execCtx(ctx, config), input)),
    }),
    defineAgentTool({
      name: "progress_question_answer",
      title: "Progress: Record answer",
      description: "Record the user's answer to an open question.",
      input: z.object({
        id: z.string().min(1).describe("Question ID like Q1"),
        choice: z.string().min(1),
        words: z.string().optional(),
      }),
      execute: async (input, ctx) => toResult(await runQuestionAnswer(execCtx(ctx, config), input)),
    }),
    defineAgentTool({
      name: "progress_deliverable_add",
      title: "Progress: Add deliverable",
      description: "Record a reviewable file, folder, report, screenshot, or URL on the Progress panel.",
      input: z.object({
        title: z.string().min(1),
        target: z.string().min(1),
        ticket: z.string().optional(),
        kind: deliverableKindSchema.optional(),
      }),
      execute: async (input, ctx) => toResult(await runDeliverableAdd(execCtx(ctx, config), input)),
    }),
    defineAgentTool({
      name: "progress_activity_add",
      title: "Progress: Log activity",
      description: "Record a milestone note in the Activity feed.",
      input: z.object({
        text: z.string().min(1),
        ticket: z.string().optional(),
      }),
      execute: async (input, ctx) => toResult(await runActivityAdd(execCtx(ctx, config), input)),
    }),
    defineAgentTool({
      name: "progress_ticker",
      title: "Progress: Set ticker",
      description: "Set or clear the single-line live status ticker at the top of the Progress panel.",
      input: z.object({
        text: z.string(),
      }),
      execute: async ({ text }, ctx) => toResult(await runTickerSet(execCtx(ctx, config), text)),
    }),
    defineAgentTool({
      name: "progress_finish",
      title: "Progress: Finish run",
      description:
        "Close the active progress run with a one-line outcome once every step is done or skipped, every question is answered, and every manual blocker is cleared.",
      input: z.object({
        outcome: z.string().min(1),
      }),
      execute: async (input, ctx) => toResult(await runFinish(execCtx(ctx, config), input)),
    }),
    defineAgentTool({
      name: "paseo_progress",
      title: "Progress CLI",
      description: 'Run a paseo-progress subcommand via argument list, e.g. ["show"] or ["ticket", "add", "Step 01: Check"].',
      input: z.object({
        args: z.array(z.string()).min(1),
      }),
      execute: async ({ args }, ctx) => toResult(await runCommandArgs(args, execCtx(ctx, config))),
    }),
  ];
}

const stampedAgents = new Set<string>();

export function stampAgentId(
  paseo: { agents: { ref(id: string): { setMetadata(patch: Record<string, string>): Promise<void> } } },
  agentId: string,
  currentMeta?: Readonly<Record<string, unknown>>,
): void {
  if (!agentId || stampedAgents.has(agentId)) return;
  if (currentMeta?.[AGENT_ID_META_KEY] === agentId) {
    stampedAgents.add(agentId);
    return;
  }
  stampedAgents.add(agentId);
  void paseo.agents
    .ref(agentId)
    .setMetadata({ [AGENT_ID_META_KEY]: agentId })
    .catch(() => {
      stampedAgents.delete(agentId);
    });
}

export const ANTIGRAVITY_ASK_QUESTION_GUARD =
  "In Paseo's Antigravity ACP runtime, never call the built-in `ask_question` tool: it cannot render a picker UI here, dumps raw `- [1] (Recommended)` text, and leaves the turn stuck running so timers cannot auto-pause. Instead, ask clarifying questions concisely in normal prose (or use `progress_question_ask` when a Progress run is active so options render as clickable cards in the Progress panel) and end your turn normally.";

export function appendProviderSystemPrompts(request: {
  provider: string;
  purpose?: "interactive" | "history";
  appendSystemPrompt?: string[];
}): string[] | undefined {
  if (request.provider !== "antigravity" || request.purpose === "history") {
    return request.appendSystemPrompt;
  }
  const existing = request.appendSystemPrompt ?? [];
  if (existing.includes(ANTIGRAVITY_ASK_QUESTION_GUARD)) return existing;
  return [...existing, ANTIGRAVITY_ASK_QUESTION_GUARD];
}

export function attachProgressTools(server: PluginServerContext, config: RuntimeConfigReader): void {
  const tools = buildProgressTools(config);
  server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    // Fire-and-forget per Paseo plugin contract: never await writes on an opening agent.
    stampAgentId(paseo, request.agentId, request.metadata);
    const appendSystemPrompt = appendProviderSystemPrompts(request);
    return {
      ...request,
      ...(appendSystemPrompt ? { appendSystemPrompt } : {}),
      tools: [...request.tools, ...tools],
      env: {
        ...request.env,
        PASEO_AGENT_ID: request.agentId,
        ...(request.workspaceId ? { PASEO_WORKSPACE_ID: request.workspaceId } : {}),
      },
    };
  });
}
