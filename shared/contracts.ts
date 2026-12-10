import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { dashboardSchema, questionModeSchema } from "./model";

export const LANGUAGE_OPTIONS = ["auto", "zh-CN", "en"] as const;
export type LanguagePreference = (typeof LANGUAGE_OPTIONS)[number];

export const progressSettings = defineSettings({
  id: "preferences",
  scope: "host",
  version: 1,
  schema: z.object({
    questionMode: questionModeSchema.default("work_around"),
    staleMinutes: z.number().int().min(0).max(240).default(20),
    language: z.enum(LANGUAGE_OPTIONS).default("auto"),
    autoOpenOnNewSession: z.boolean().default(true),
  }),
});

export const watchPreferencesSub = defineSubscription({
  name: "progress.preferences.watch",
  input: z.object({}),
  event: z.object({
    autoOpenOnNewSession: z.boolean(),
  }),
});

export const workspaceStreamSummarySchema = z.object({
  streamKey: z.string(),
  agentId: z.string().nullable(),
  title: z.string(),
  status: z.enum(["running", "paused", "finished"]),
  doneCount: z.number().int().nonnegative(),
  activeCount: z.number().int().nonnegative(),
  elapsedMs: z.number().nonnegative(),
  openQuestions: z.number().int().nonnegative(),
  blockers: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export type WorkspaceStreamSummary = z.infer<typeof workspaceStreamSummarySchema>;

export const getDashboardRpc = defineRpc({
  name: "progress.dashboard.get",
  input: z.object({
    workspaceId: z.string(),
    workspaceDirectory: z.string().min(1),
    streamKey: z.string().optional(),
    focusedAgentId: z.string().optional(),
    agentHasLiveFocus: z.boolean().optional(),
  }),
  output: z.object({
    configured: z.boolean(),
    root: z.string(),
    file: z.string(),
    selectedStreamKey: z.string().nullable(),
    streams: z.array(workspaceStreamSummarySchema),
    serverNowMs: z.number(),
    staleMinutes: z.number().int().nonnegative(),
    questionMode: questionModeSchema,
    dashboard: dashboardSchema,
  }),
});

export const getAttentionRpc = defineRpc({
  name: "progress.attention.get",
  input: z.object({
    workspaceId: z.string(),
    workspaceDirectory: z.string().min(1),
    agentId: z.string().optional(),
  }),
  output: z.object({
    configured: z.boolean(),
    active: z.boolean(),
    doneCount: z.number().int().nonnegative(),
    activeCount: z.number().int().nonnegative(),
    elapsedMs: z.number().nonnegative(),
    openQuestions: z.number().int().nonnegative(),
    blockers: z.number().int().nonnegative(),
    serverNowMs: z.number(),
  }),
});

export const answerQuestionRpc = defineRpc({
  name: "progress.question.answer",
  input: z.object({
    workspaceId: z.string().optional(),
    workspaceDirectory: z.string().min(1),
    streamKey: z.string().optional(),
    questionId: z.string().min(1),
    choice: z.string().min(1),
    words: z.string().optional(),
    agentId: z.string().optional(),
  }),
  output: z.object({
    recorded: z.boolean(),
    sentToAgent: z.boolean(),
  }),
});

export const PROGRESS_TOOL_NAMES = [
  "progress_show",
  "progress_start",
  "progress_ticket_add",
  "progress_ticket_update",
  "progress_question_ask",
  "progress_question_answer",
  "progress_deliverable_add",
  "progress_activity_add",
  "progress_ticker",
  "progress_finish",
  "paseo_progress",
] as const;

export type ProgressToolName = (typeof PROGRESS_TOOL_NAMES)[number];
