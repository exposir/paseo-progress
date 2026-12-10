import { useSettings } from "@getpaseo/plugin/client";
import { progressSettings, type LanguagePreference } from "../shared/contracts";
import type { Locale } from "../shared/format";

export interface Messages {
  locale: Locale;
  panelTitle: string;
  emptyTitle: string;
  emptyBody: string;
  loading: string;
  loadError: string;
  running: string;
  paused: string;
  pausedHint: string;
  finished: string;
  completedOf: (done: number, total: number, label: string) => string;
  percentDone: (pct: number) => string;
  activeStepRunning: (index: number, label: string) => string;
  activeStepPaused: (index: number, label: string) => string;
  elapsedLabel: (dur: string) => string;
  totalDurationLabel: (dur: string) => string;
  stepElapsed: (dur: string) => string;
  stepTook: (dur: string) => string;
  lastUpdated: (rel: string) => string;
  nowWorking: string;
  blockersTitle: string;
  staleReason: (mins: number) => string;
  questionsTitle: string;
  recommended: string;
  customReplyPlaceholder: string;
  sendReply: string;
  sentReply: string;
  waitingFor: (id: string) => string;
  stagePrefix: (stage: string) => string;
  tabSteps: (label: string, count: number) => string;
  tabDeliverables: (count: number) => string;
  tabActivity: (count: number) => string;
  tabHistory: (count: number) => string;
  noDeliverables: string;
  noActivity: string;
  noHistory: string;
  outcomeLabel: string;
  settingsTitle: string;
  sectionQuestions: string;
  questionModeLabel: string;
  questionModeHint: string;
  modeStop: string;
  modeWorkAround: string;
  modeKeepBuilding: string;
  sectionStale: string;
  staleMinutesLabel: string;
  staleMinutesHint: string;
  staleOff: string;
  staleMinsOption: (m: number) => string;
  sectionDisplay: string;
  autoOpenLabel: string;
  autoOpenHint: string;
  languageLabel: string;
  languageHint: string;
  languageAuto: string;
}

const ZH: Messages = {
  locale: "zh-CN",
  panelTitle: "进度看板",
  emptyTitle: "暂无运行中的任务",
  emptyBody: "当 Agent 在此工作区调用 progress_start 后，这里会实时展示步骤进度与真实耗时。",
  loading: "正在加载进度...",
  loadError: "读取进度失败：",
  running: "进行中",
  paused: "已暂停",
  pausedHint: "Agent 当前未在运行，计时已暂停",
  finished: "已完成",
  completedOf: (done, total, label) => `${label} 已完成 ${done}/${total}`,
  percentDone: (pct) => `${pct}% 已完成`,
  activeStepRunning: (index, label) => `${label} ${index} 进行中`,
  activeStepPaused: (index, label) => `${label} ${index} 已暂停`,
  elapsedLabel: (dur) => `已用 ${dur}`,
  totalDurationLabel: (dur) => `总耗时 ${dur}`,
  stepElapsed: (dur) => `已用 ${dur}`,
  stepTook: (dur) => `耗时 ${dur}`,
  lastUpdated: (rel) => `最后更新于 ${rel}`,
  nowWorking: "当前进展",
  blockersTitle: "需要关注",
  staleReason: (mins) => `超过 ${mins} 分钟未更新`,
  questionsTitle: "待拍板问题",
  recommended: "推荐",
  customReplyPlaceholder: "输入补充说明或自定义决定...",
  sendReply: "发送决定",
  sentReply: "已记录",
  waitingFor: (id) => `等待 ${id}`,
  stagePrefix: (stage) => `阶段：${stage}`,
  tabSteps: (label, count) => `${label} (${count})`,
  tabDeliverables: (count) => `产出 (${count})`,
  tabActivity: (count) => `动态 (${count})`,
  tabHistory: (count) => `历史 (${count})`,
  noDeliverables: "暂无产出物",
  noActivity: "暂无动态记录",
  noHistory: "暂无历史运行记录",
  outcomeLabel: "结果",
  settingsTitle: "进度看板设置",
  sectionQuestions: "提问策略",
  questionModeLabel: "Agent 提问后如何行动",
  questionModeHint: "决定 Agent 发起决策问题后是否暂停等待你的回复。",
  modeStop: "暂停等待（Stop）",
  modeWorkAround: "绕开继续其他步骤（Work around）",
  modeKeepBuilding: "按推荐方案先做（Keep building）",
  sectionStale: "静默提醒",
  staleMinutesLabel: "无更新静默提醒阈值",
  staleMinutesHint: "仅当进行中的步骤长时间无更新时提示，不再按猜想估时误报卡住。",
  staleOff: "关闭静默提醒",
  staleMinsOption: (m) => `${m} 分钟无更新后提醒`,
  sectionDisplay: "显示",
  autoOpenLabel: "新会话默认展示 Progress",
  autoOpenHint: "新建工作区或新会话时，自动在右侧栏展开进度看板（仅桌面宽屏生效，手动关闭后不会重复弹出）。",
  languageLabel: "界面语言",
  languageHint: "切换看板显示语言。",
  languageAuto: "跟随系统（默认中文）",
};

const EN: Messages = {
  locale: "en",
  panelTitle: "Progress",
  emptyTitle: "No active run yet",
  emptyBody: "Once an agent calls progress_start in this workspace, live steps and real elapsed time appear here.",
  loading: "Loading progress...",
  loadError: "Failed to load progress: ",
  running: "Running",
  paused: "Paused",
  pausedHint: "Agent is idle; timer paused",
  finished: "Finished",
  completedOf: (done, total, label) => `${done}/${total} ${label}s done`,
  percentDone: (pct) => `${pct}% done`,
  activeStepRunning: (index, label) => `${label} ${index} active`,
  activeStepPaused: (index, label) => `${label} ${index} paused`,
  elapsedLabel: (dur) => `Elapsed ${dur}`,
  totalDurationLabel: (dur) => `Took ${dur}`,
  stepElapsed: (dur) => `${dur}`,
  stepTook: (dur) => `${dur}`,
  lastUpdated: (rel) => `Updated ${rel}`,
  nowWorking: "Current",
  blockersTitle: "Needs attention",
  staleReason: (mins) => `No update for ${mins}m`,
  questionsTitle: "Open questions",
  recommended: "Recommended",
  customReplyPlaceholder: "Add notes or type your own decision...",
  sendReply: "Send",
  sentReply: "Recorded",
  waitingFor: (id) => `Waits for ${id}`,
  stagePrefix: (stage) => `Stage: ${stage}`,
  tabSteps: (label, count) => `${label}s (${count})`,
  tabDeliverables: (count) => `Deliverables (${count})`,
  tabActivity: (count) => `Activity (${count})`,
  tabHistory: (count) => `History (${count})`,
  noDeliverables: "No deliverables yet",
  noActivity: "No activity yet",
  noHistory: "No previous runs yet",
  outcomeLabel: "Outcome",
  settingsTitle: "Progress Settings",
  sectionQuestions: "Questions",
  questionModeLabel: "While waiting for an answer",
  questionModeHint: "Controls what agents do after posting a decision question.",
  modeStop: "Stop and wait",
  modeWorkAround: "Work around affected steps",
  modeKeepBuilding: "Keep building on recommendation",
  sectionStale: "Inactivity alert",
  staleMinutesLabel: "Alert after no updates",
  staleMinutesHint: "Flags a working step only after real inactivity—never guessed estimates.",
  staleOff: "Off",
  staleMinsOption: (m) => `After ${m} minutes`,
  sectionDisplay: "Display",
  autoOpenLabel: "Open Progress on new sessions",
  autoOpenHint: "Automatically open Progress in the right sidebar for new workspaces and sessions on desktop (won't re-open after you close it).",
  languageLabel: "Language",
  languageHint: "Choose dashboard display language.",
  languageAuto: "Auto",
};

export function resolveLocale(pref: LanguagePreference): Locale {
  if (pref === "en") return "en";
  return "zh-CN";
}

export function messagesFor(locale: Locale): Messages {
  return locale === "en" ? EN : ZH;
}

export function useMessages(): Messages {
  const settings = useSettings(progressSettings);
  const pref: LanguagePreference = settings.status === "ready" ? settings.values.language : "auto";
  return messagesFor(resolveLocale(pref));
}
