import { type PluginWorkspacePanelProps, useAgent, useComposers, useRpc, useWorkspace } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import React, { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import { answerQuestionRpc, getDashboardRpc, type WorkspaceStreamSummary } from "../shared/contracts";
import { formatClock, formatDuration, formatRelativeTime } from "../shared/format";
import { runElapsedMs, ticketElapsedMs, type Blocker, type Dashboard, type Question, type Ticket } from "../shared/model";
import {
  buildProgressSegments,
  findActiveStepIndex,
  formatStepDuration,
  isAgentRunning,
  liveTickIntervalMs,
  localizeItemLabel,
  resolveWaitsForLabel,
} from "../shared/presentation";
import { extractFocusedAgentId } from "../shared/selection";
import { useMessages, type Messages } from "./i18n";

type Colors = PluginWorkspacePanelProps["theme"]["colors"];
type TabId = "steps" | "deliverables" | "activity" | "history";

type PanelProps = PluginWorkspacePanelProps & {
  openSettings(): void;
};

export function ProgressPanel(props: PanelProps) {
  return <WorkspaceProgress key={`${props.host.id}:${props.workspaceId}`} {...props} />;
}

function useLiveNow(active: boolean, serverNowMs?: number, intervalMs = 1000): number {
  const [offsetMs, setOffsetMs] = useState(0);
  const [nowMs, setNowMs] = useState(() => serverNowMs ?? Date.now());

  useEffect(() => {
    if (serverNowMs === undefined) return;
    const nextOffset = serverNowMs - Date.now();
    setOffsetMs(nextOffset);
    setNowMs(serverNowMs);
  }, [serverNowMs]);

  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => {
      setNowMs(Date.now() + offsetMs);
    }, intervalMs);
    return () => clearInterval(id);
  }, [active, offsetMs, intervalMs]);

  return nowMs;
}

function WorkspaceProgress({ theme, workspaceId, host, layout, openSettings }: PanelProps) {
  const m = useMessages();
  const colors = theme.colors;
  const directory = useWorkspace(workspaceId, (ws) => ws.directory);
  const workspaceRunning = useWorkspace(workspaceId, (ws) => ws.status === "running") ?? false;
  const focusedComposers = useComposers({ focused: true });
  const rawFocusedAgentId = extractFocusedAgentId(focusedComposers);
  const focusedAgentWorkspace = useAgent(rawFocusedAgentId ?? "__none__", (a) => a.workspaceId);
  const inWorkspaceFocusedAgentId =
    rawFocusedAgentId && focusedAgentWorkspace === workspaceId ? rawFocusedAgentId : null;

  const [lastFocusedAgentId, setLastFocusedAgentId] = useState<string | null>(null);
  const [selectedStreamKey, setSelectedStreamKey] = useState<string | undefined>(undefined);
  const fetchDashboard = useRpc(getDashboardRpc);

  useEffect(() => {
    if (!inWorkspaceFocusedAgentId) return;
    setLastFocusedAgentId((prev) => {
      if (prev !== inWorkspaceFocusedAgentId) {
        setSelectedStreamKey(undefined);
      }
      return inWorkspaceFocusedAgentId;
    });
  }, [inWorkspaceFocusedAgentId]);

  const query = useQuery({
    queryKey: [
      "progress-v2",
      "dashboard",
      host.id,
      workspaceId,
      directory,
      selectedStreamKey ?? "auto",
      lastFocusedAgentId ?? "none",
      Boolean(inWorkspaceFocusedAgentId),
    ],
    enabled: Boolean(directory),
    queryFn: () =>
      fetchDashboard({
        workspaceId,
        workspaceDirectory: directory!,
        ...(selectedStreamKey ? { streamKey: selectedStreamKey } : {}),
        ...(lastFocusedAgentId ? { focusedAgentId: lastFocusedAgentId } : {}),
        agentHasLiveFocus: Boolean(inWorkspaceFocusedAgentId),
      }),
    refetchOnMount: "always",
    refetchInterval: (q) => {
      const r = q.state.data?.dashboard.run;
      return r && !r.finishedAt && r.activeSince ? 2000 : 4000;
    },
  });

  const data = query.data;
  const activeStream = useMemo(
    () => data?.streams.find((s) => s.streamKey === data.selectedStreamKey) ?? null,
    [data?.selectedStreamKey, data?.streams],
  );
  const ownerAgentRunning = useAgent(activeStream?.agentId ?? "__none__", (a) => isAgentRunning(a));
  const isTerminalStream = Boolean(activeStream?.agentId?.startsWith("term-"));
  const ownerRunning = isTerminalStream
    ? true
    : activeStream?.agentId && ownerAgentRunning !== null
      ? ownerAgentRunning
      : workspaceRunning;

  const run = data?.dashboard.run ?? null;
  const isFinished = Boolean(run?.finishedAt);
  const isActivelyTicking = Boolean(run && !isFinished && run.activeSince && ownerRunning);
  const tickIntervalMs = isActivelyTicking
    ? liveTickIntervalMs(run, data?.dashboard.tickets ?? [], data?.serverNowMs ?? Date.now())
    : 1000;
  const liveNowMs = useLiveNow(isActivelyTicking, data?.serverNowMs, tickIntervalMs);
  // If owner agent/workspace is idle on an unpaused legacy run, freeze display at last recorded event time.
  const frozenFallbackMs = data?.dashboard.updatedAt ? Date.parse(data.dashboard.updatedAt) : liveNowMs;
  const displayNowMs = isActivelyTicking || isFinished || !run?.activeSince ? liveNowMs : frozenFallbackMs;
  const pad = layout.compact ? 12 : 16;

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.surface0 }}
      contentContainerStyle={{ padding: pad, gap: 14, paddingBottom: 28 }}
    >
      {query.isPending ? (
        <View style={{ paddingVertical: 24, alignItems: "center", gap: 8 }}>
          <ActivityIndicator color={colors.foregroundMuted} />
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{m.loading}</Text>
        </View>
      ) : null}

      {query.error ? (
        <View
          style={{
            padding: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: colors.statusDanger,
            backgroundColor: colors.surface1,
          }}
        >
          <Text style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 18 }}>
            {m.loadError}
            {query.error instanceof Error ? query.error.message : String(query.error)}
          </Text>
        </View>
      ) : null}

      {data && !data.configured ? (
        <EmptyView colors={colors} m={m} openSettings={openSettings} />
      ) : null}

      {data && (data.streams.length > 1 || (!data.configured && data.streams.length > 0)) ? (
        <StreamSwitcher
          colors={colors}
          streams={data.streams}
          selectedKey={data.selectedStreamKey}
          onSelect={(key) => setSelectedStreamKey(key)}
        />
      ) : null}

      {data && data.configured && data.dashboard.run ? (
        <DashboardBody
          colors={colors}
          m={m}
          dashboard={data.dashboard}
          nowMs={displayNowMs}
          relativeNowMs={liveNowMs}
          isPaused={Boolean(!isFinished && (!run?.activeSince || !ownerRunning))}
          staleMinutes={data.staleMinutes}
          streamKey={data.selectedStreamKey ?? undefined}
          workspaceDirectory={data.root}
          hostId={host.id}
          workspaceId={workspaceId}
          openSettings={openSettings}
        />
      ) : null}
    </ScrollView>
  );
}

function StreamSwitcher({
  colors,
  streams,
  selectedKey,
  onSelect,
}: {
  colors: Colors;
  streams: WorkspaceStreamSummary[];
  selectedKey: string | null;
  onSelect(streamKey: string): void;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
      {streams.map((s) => {
        const selected = s.streamKey === selectedKey;
        const statusIcon =
          s.status === "running"
            ? "Play"
            : s.status === "paused"
              ? "Pause"
              : "CheckCircle2";
        const statusColor =
          s.status === "running"
            ? colors.accent
            : s.status === "paused"
              ? colors.statusWarning
              : colors.statusSuccess;
        return (
          <Pressable
            key={s.streamKey}
            accessibilityRole="tab"
            onPress={() => onSelect(s.streamKey)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              borderWidth: 1,
              borderColor: selected ? colors.accent : colors.border,
              backgroundColor: selected ? colors.surface2 : colors.surface1,
              maxWidth: 210,
            }}
          >
            <Icon name={statusIcon} size={11} color={statusColor} />
            <Text
              numberOfLines={1}
              style={{
                color: selected ? colors.foreground : colors.foregroundMuted,
                fontSize: 12,
                fontWeight: selected ? "600" : "400",
                flexShrink: 1,
              }}
            >
              {s.title}
            </Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {s.doneCount}/{s.activeCount}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

function EmptyView({ colors, m, openSettings }: { colors: Colors; m: Messages; openSettings(): void }) {
  return (
    <View
      style={{
        padding: 18,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="ListChecks" size={16} color={colors.foregroundMuted} />
          <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "600" }}>{m.emptyTitle}</Text>
        </View>
        <Pressable accessibilityRole="button" onPress={openSettings} style={{ padding: 4 }}>
          <Icon name="Settings" size={16} color={colors.foregroundMuted} />
        </Pressable>
      </View>
      <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 19 }}>{m.emptyBody}</Text>
    </View>
  );
}

function DashboardBody({
  colors,
  m,
  dashboard,
  nowMs,
  relativeNowMs,
  isPaused,
  staleMinutes,
  streamKey,
  workspaceDirectory,
  hostId,
  workspaceId,
  openSettings,
}: {
  colors: Colors;
  m: Messages;
  dashboard: Dashboard;
  nowMs: number;
  relativeNowMs: number;
  isPaused: boolean;
  staleMinutes: number;
  streamKey?: string;
  workspaceDirectory: string;
  hostId: string;
  workspaceId: string;
  openSettings(): void;
}) {
  const [activeTab, setActiveTab] = useState<TabId>("steps");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const run = dashboard.run!;
  const isFinished = Boolean(run.finishedAt);
  const displayItemLabel = localizeItemLabel(run.itemLabel, m.locale);
  const activeStepIndex = useMemo(() => findActiveStepIndex(dashboard.tickets), [dashboard.tickets]);
  const totalElapsedMs = runElapsedMs(run, nowMs);
  const totalDurationText = formatDuration(totalElapsedMs, m.locale, true);

  const visibleTabs = useMemo(() => {
    const list: Array<{ id: TabId; label: string }> = [
      { id: "steps", label: m.tabSteps(displayItemLabel, dashboard.tickets.length) },
    ];
    if (dashboard.deliverables.length > 0) {
      list.push({ id: "deliverables", label: m.tabDeliverables(dashboard.deliverables.length) });
    }
    if (dashboard.activities.length > 0) {
      list.push({ id: "activity", label: m.tabActivity(dashboard.activities.length) });
    }
    if (dashboard.previousRuns.length > 0) {
      list.push({ id: "history", label: m.tabHistory(dashboard.previousRuns.length) });
    }
    return list;
  }, [dashboard.activities.length, dashboard.deliverables.length, dashboard.previousRuns.length, dashboard.tickets.length, displayItemLabel, m]);

  useEffect(() => {
    if (!visibleTabs.some((t) => t.id === activeTab)) {
      setActiveTab("steps");
    }
  }, [activeTab, visibleTabs]);

  return (
    <View style={{ gap: 14 }}>
      {/* Header */}
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
          <Text style={{ color: colors.foreground, fontSize: 16, fontWeight: "700", flex: 1, lineHeight: 22 }}>
            {run.title}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={m.settingsTitle}
            onPress={openSettings}
            style={{ padding: 4, borderRadius: 6 }}
          >
            <Icon name="Settings" size={16} color={colors.foregroundMuted} />
          </Pressable>
        </View>

        {run.subtitle ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>{run.subtitle}</Text>
        ) : null}

        <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 2 }}>
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 2,
              borderRadius: 999,
              backgroundColor: isFinished ? colors.surface2 : colors.surface1,
              borderWidth: 1,
              borderColor: isFinished
                ? colors.statusSuccess
                : isPaused
                  ? colors.statusWarning
                  : colors.accent,
            }}
          >
            <Text
              style={{
                color: isFinished ? colors.statusSuccess : isPaused ? colors.statusWarning : colors.accent,
                fontSize: 11,
                fontWeight: "600",
              }}
            >
              {isFinished ? m.finished : isPaused ? m.paused : m.running}
            </Text>
          </View>
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {m.completedOf(dashboard.progress.doneCount, dashboard.progress.activeCount, displayItemLabel)}
          </Text>
          {dashboard.updatedAt ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <Icon name="Clock" size={12} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                {m.lastUpdated(formatRelativeTime(dashboard.updatedAt, relativeNowMs, m.locale))}
              </Text>
            </View>
          ) : null}
        </View>
      </View>

      {/* Progress Bar + REAL Elapsed Time */}
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6, flex: 1 }}>
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
              {m.percentDone(dashboard.progress.percent)}
            </Text>
            {!isFinished && activeStepIndex !== null ? (
              <Text
                style={{
                  color: isPaused ? colors.statusWarning : colors.foregroundMuted,
                  fontSize: 12,
                  fontWeight: "500",
                }}
              >
                ·{" "}
                {isPaused
                  ? m.activeStepPaused(activeStepIndex, displayItemLabel)
                  : m.activeStepRunning(activeStepIndex, displayItemLabel)}
              </Text>
            ) : null}
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <Icon
              name={isPaused ? "Pause" : "Clock"}
              size={13}
              color={isFinished ? colors.statusSuccess : isPaused ? colors.statusWarning : colors.accent}
            />
            <Text
              style={{
                color: isFinished ? colors.foreground : isPaused ? colors.statusWarning : colors.accent,
                fontSize: 13,
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
              }}
            >
              {isFinished ? m.totalDurationLabel(totalDurationText) : m.elapsedLabel(totalDurationText)}
            </Text>
          </View>
        </View>
        <SegmentedProgressBar colors={colors} tickets={dashboard.tickets} isPaused={isPaused} />
      </View>

      {/* Finished Outcome Banner */}
      {isFinished && run.outcome ? (
        <View
          style={{
            padding: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: colors.statusSuccess,
            backgroundColor: colors.surface1,
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 8,
          }}
        >
          <Icon name="CheckCircle2" size={15} color={colors.statusSuccess} />
          <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 18, flex: 1 }}>{run.outcome}</Text>
        </View>
      ) : null}

      {/* Live Ticker */}
      {dashboard.ticker && !isFinished ? (
        <View
          style={{
            paddingHorizontal: 12,
            paddingVertical: 9,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            flexDirection: "row",
            alignItems: "center",
            gap: 8,
          }}
        >
          <Icon name="Activity" size={14} color={colors.accent} />
          <Text style={{ color: colors.foreground, fontSize: 12, flex: 1 }} numberOfLines={2}>
            {dashboard.ticker.text}
          </Text>
        </View>
      ) : null}

      {/* Blockers / Long Inactivity */}
      {dashboard.blockers.length > 0 ? (
        <BlockersCard colors={colors} m={m} blockers={dashboard.blockers} nowMs={nowMs} staleMinutes={staleMinutes} />
      ) : null}

      {/* Open Questions */}
      {dashboard.questions.open.length > 0 ? (
        <View style={{ gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="MessageCircleQuestion" size={14} color={colors.accent} />
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
              {m.questionsTitle} ({dashboard.questions.open.length})
            </Text>
          </View>
          {dashboard.questions.open.map((q) => (
            <QuestionCard
              key={q.id}
              colors={colors}
              m={m}
              question={q}
              streamKey={streamKey}
              workspaceDirectory={workspaceDirectory}
              hostId={hostId}
              workspaceId={workspaceId}
            />
          ))}
        </View>
      ) : null}

      {/* Tabs */}
      {visibleTabs.length > 1 ? (
        <View style={{ flexDirection: "row", gap: 6, flexWrap: "wrap" }}>
          {visibleTabs.map((tab) => {
            const active = tab.id === activeTab;
            return (
              <Pressable
                key={tab.id}
                accessibilityRole="tab"
                onPress={() => setActiveTab(tab.id)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 5,
                  borderRadius: 8,
                  backgroundColor: active ? colors.surface2 : "transparent",
                  borderWidth: 1,
                  borderColor: active ? colors.border : "transparent",
                }}
              >
                <Text
                  style={{
                    color: active ? colors.foreground : colors.foregroundMuted,
                    fontSize: 12,
                    fontWeight: active ? "600" : "400",
                  }}
                >
                  {tab.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}

      {/* Tab Content */}
      {activeTab === "steps" ? (
        <View
          style={{
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            overflow: "hidden",
          }}
        >
          <View
            style={{
              paddingHorizontal: 12,
              paddingVertical: 9,
              borderBottomWidth: 1,
              borderBottomColor: colors.border,
              flexDirection: "row",
              alignItems: "center",
              gap: 6,
            }}
          >
            <Icon name="ListChecks" size={14} color={colors.foregroundMuted} />
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{displayItemLabel}</Text>
          </View>
          {(() => {
            let activeSeq = 0;
            return dashboard.tickets.map((ticket, index) => {
              const stepNumber = ticket.status === "skipped" ? null : ++activeSeq;
              return (
                <StepRow
                  key={ticket.id}
                  colors={colors}
                  m={m}
                  ticket={ticket}
                  allTickets={dashboard.tickets}
                  displayItemLabel={displayItemLabel}
                  stepNumber={stepNumber}
                  nowMs={nowMs}
                  isPaused={isPaused}
                  expanded={expandedId === ticket.id}
                  isLast={index === dashboard.tickets.length - 1}
                  onToggle={() => setExpandedId((cur) => (cur === ticket.id ? null : ticket.id))}
                />
              );
            });
          })()}
        </View>
      ) : null}

      {activeTab === "deliverables" ? (
        <View
          style={{
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            padding: 12,
            gap: 10,
          }}
        >
          {dashboard.deliverables.length === 0 ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{m.noDeliverables}</Text>
          ) : (
            dashboard.deliverables.map((d) => (
              <View key={d.id} style={{ gap: 2 }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                  <Icon name="FileText" size={13} color={colors.accent} />
                  <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600", flex: 1 }}>{d.title}</Text>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{formatClock(d.addedAt)}</Text>
                </View>
                <Text selectable style={{ color: colors.foregroundMuted, fontSize: 12, paddingLeft: 19 }}>
                  {d.target}
                </Text>
              </View>
            ))
          )}
        </View>
      ) : null}

      {activeTab === "activity" ? (
        <View
          style={{
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            padding: 12,
            gap: 10,
          }}
        >
          {dashboard.activities.length === 0 ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{m.noActivity}</Text>
          ) : (
            dashboard.activities.map((a) => (
              <View key={a.id} style={{ flexDirection: "row", gap: 8, alignItems: "flex-start" }}>
                <Text style={{ color: colors.foregroundMuted, fontSize: 11, marginTop: 2 }}>{formatClock(a.at)}</Text>
                <Text style={{ color: colors.foreground, fontSize: 12, lineHeight: 18, flex: 1 }}>{a.text}</Text>
              </View>
            ))
          )}
        </View>
      ) : null}

      {activeTab === "history" ? (
        <View
          style={{
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.border,
            backgroundColor: colors.surface1,
            padding: 12,
            gap: 12,
          }}
        >
          {dashboard.previousRuns.length === 0 ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{m.noHistory}</Text>
          ) : (
            dashboard.previousRuns.map((prev, idx) => (
              <View key={`${prev.startedAt}-${idx}`} style={{ gap: 3 }}>
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
                  <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600", flex: 1 }}>
                    {prev.title}
                  </Text>
                  <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                    {m.totalDurationLabel(formatDuration(prev.durationMs, m.locale, true))}
                  </Text>
                </View>
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  {m.completedOf(prev.doneCount, prev.totalCount, localizeItemLabel(prev.itemLabel, m.locale))}
                  {prev.outcome ? ` · ${prev.outcome}` : ""}
                </Text>
              </View>
            ))
          )}
        </View>
      ) : null}
    </View>
  );
}

function SegmentedProgressBar({
  colors,
  tickets,
  isPaused,
}: {
  colors: Colors;
  tickets: Ticket[];
  isPaused: boolean;
}) {
  const segments = buildProgressSegments(tickets, isPaused);
  if (segments.length === 0) {
    return <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.surface2 }} />;
  }
  return (
    <View style={{ flexDirection: "row", gap: 4, height: 8 }}>
      {segments.map((seg) => {
        if (seg.tone === "done") {
          return <View key={seg.id} style={{ flex: 1, borderRadius: 4, backgroundColor: colors.statusSuccess }} />;
        }
        if (seg.tone === "blocked") {
          return <View key={seg.id} style={{ flex: 1, borderRadius: 4, backgroundColor: colors.statusDanger }} />;
        }
        if (seg.tone === "working" || seg.tone === "paused") {
          const activeColor = seg.tone === "paused" ? colors.statusWarning : colors.accent;
          const fillWidth: `${number}%` = seg.indeterminate ? "100%" : `${seg.fillPercent}%`;
          return (
            <View
              key={seg.id}
              style={{
                flex: 1,
                borderRadius: 4,
                backgroundColor: colors.surface2,
                borderWidth: 1,
                borderColor: activeColor,
                overflow: "hidden",
              }}
            >
              {seg.indeterminate || seg.fillPercent > 0 ? (
                <View
                  style={{
                    width: fillWidth,
                    height: "100%",
                    backgroundColor: activeColor,
                    opacity: seg.indeterminate ? 0.18 : 0.9,
                  }}
                />
              ) : null}
            </View>
          );
        }
        return <View key={seg.id} style={{ flex: 1, borderRadius: 4, backgroundColor: colors.surface2 }} />;
      })}
    </View>
  );
}

function BlockersCard({
  colors,
  m,
  blockers,
  nowMs,
  staleMinutes,
}: {
  colors: Colors;
  m: Messages;
  blockers: Blocker[];
  nowMs: number;
  staleMinutes: number;
}) {
  return (
    <View
      style={{
        padding: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: colors.statusDanger,
        backgroundColor: colors.surface1,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
        <Icon name="OctagonAlert" size={14} color={colors.statusDanger} />
        <Text style={{ color: colors.statusDanger, fontSize: 13, fontWeight: "600" }}>{m.blockersTitle}</Text>
      </View>
      {blockers.map((b) => {
        const reasonText = b.kind === "stale" ? m.staleReason(staleMinutes) : b.reason;
        return (
          <View key={b.id} style={{ gap: 2 }}>
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>{b.title}</Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {reasonText} · {m.lastUpdated(formatRelativeTime(b.since, nowMs, m.locale))}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

function StepRow({
  colors,
  m,
  ticket,
  allTickets,
  displayItemLabel,
  stepNumber,
  nowMs,
  isPaused,
  expanded,
  isLast,
  onToggle,
}: {
  colors: Colors;
  m: Messages;
  ticket: Ticket;
  allTickets: readonly Ticket[];
  displayItemLabel: string;
  stepNumber: number | null;
  nowMs: number;
  isPaused: boolean;
  expanded: boolean;
  isLast: boolean;
  onToggle(): void;
}) {
  const elapsed = ticketElapsedMs(ticket, nowMs);
  const durationLabel = formatStepDuration(ticket.status, elapsed, m.locale, {
    elapsed: m.stepElapsed,
    took: m.stepTook,
  });

  const iconName =
    ticket.status === "done"
      ? "CheckCircle2"
      : ticket.status === "working"
        ? isPaused
          ? "Pause"
          : "Play"
        : ticket.status === "blocked"
          ? "OctagonAlert"
          : ticket.status === "skipped"
            ? "MinusCircle"
            : "Circle";

  const iconColor =
    ticket.status === "done"
      ? colors.statusSuccess
      : ticket.status === "working"
        ? isPaused
          ? colors.statusWarning
          : colors.accent
        : ticket.status === "blocked"
          ? colors.statusDanger
          : colors.foregroundMuted;

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onToggle}
      style={({ pressed }) => ({
        paddingHorizontal: 12,
        paddingVertical: 11,
        borderBottomWidth: isLast ? 0 : 1,
        borderBottomColor: colors.border,
        backgroundColor: pressed ? colors.surface2 : ticket.status === "working" ? colors.surface0 : "transparent",
        gap: 6,
      })}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
        <Text
          style={{
            minWidth: 16,
            textAlign: "right",
            marginTop: 1,
            fontSize: 12,
            fontVariant: ["tabular-nums"],
            fontWeight: ticket.status === "working" ? "600" : "500",
            color:
              ticket.status === "working"
                ? isPaused
                  ? colors.statusWarning
                  : colors.accent
                : colors.foregroundMuted,
          }}
        >
          {stepNumber !== null ? String(stepNumber) : "–"}
        </Text>
        <View style={{ marginTop: 2 }}>
          <Icon name={iconName} size={15} color={iconColor} />
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <Text
            style={{
              color: ticket.status === "skipped" ? colors.foregroundMuted : colors.foreground,
              fontSize: 13,
              fontWeight: ticket.status === "working" ? "600" : "500",
              lineHeight: 19,
            }}
          >
            {ticket.title}
          </Text>
          {ticket.stage ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{m.stagePrefix(ticket.stage)}</Text>
          ) : null}
          {ticket.status === "not_started" && ticket.waitsFor ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {m.waitingFor(resolveWaitsForLabel(ticket.waitsFor, allTickets, displayItemLabel, m.locale))}
            </Text>
          ) : null}
          {ticket.progress && (ticket.progress.detail || ticket.progress.percent !== undefined) ? (
            <Text style={{ color: colors.accent, fontSize: 12 }}>
              {[
                ticket.progress.detail,
                ticket.progress.percent !== undefined ? `${ticket.progress.percent}%` : null,
                ticket.progress.eta ? `ETA ${ticket.progress.eta}` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          ) : null}
        </View>
        {durationLabel ? (
          <Text
            style={{
              color:
                ticket.status === "working"
                  ? isPaused
                    ? colors.statusWarning
                    : colors.accent
                  : colors.foregroundMuted,
              fontSize: 12,
              fontWeight: ticket.status === "working" ? "600" : "400",
              fontVariant: ["tabular-nums"],
              marginTop: 1,
            }}
          >
            {durationLabel}
          </Text>
        ) : null}
      </View>

      {expanded ? (
        <View style={{ paddingLeft: 24, paddingTop: 4, gap: 4 }}>
          {ticket.note ? <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{ticket.note}</Text> : null}
          {ticket.source ? (
            <Text selectable style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {ticket.source}
            </Text>
          ) : null}
          {ticket.history.map((h, i) => (
            <Text key={`${h.at}-${i}`} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
              {formatClock(h.at)} · {[h.status, h.stage, h.note].filter(Boolean).join(" / ")}
            </Text>
          ))}
        </View>
      ) : null}
    </Pressable>
  );
}

function QuestionCard({
  colors,
  m,
  question,
  streamKey,
  workspaceDirectory,
  hostId,
  workspaceId,
}: {
  colors: Colors;
  m: Messages;
  question: Question;
  streamKey?: string;
  workspaceDirectory: string;
  hostId: string;
  workspaceId: string;
}) {
  const [customWords, setCustomWords] = useState("");
  const answerRpc = useRpc(answerQuestionRpc);
  const queryClient = useQueryClient();

  const submit = useMutation({
    mutationFn: (payload: { choice: string; words?: string }) =>
      answerRpc({
        workspaceId,
        workspaceDirectory,
        streamKey,
        questionId: question.id,
        choice: payload.choice,
        words: payload.words,
        agentId: question.agentId,
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["progress-v2", "dashboard", hostId, workspaceId] });
    },
  });

  return (
    <View
      style={{
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: colors.accent,
        backgroundColor: colors.surface1,
        gap: 10,
      }}
    >
      <View style={{ gap: 4 }}>
        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "700" }}>
          {question.id}: {question.title}
        </Text>
        <Text style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }}>{question.question}</Text>
        {question.background ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>{question.background}</Text>
        ) : null}
      </View>

      <View style={{ gap: 6 }}>
        {question.options.map((opt) => {
          const isRec = opt.letter.toLowerCase() === question.recommend.toLowerCase();
          return (
            <Pressable
              key={opt.letter}
              disabled={submit.isPending}
              accessibilityRole="button"
              onPress={() => submit.mutate({ choice: opt.letter, words: customWords.trim() || undefined })}
              style={({ pressed }) => ({
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: isRec ? colors.accent : colors.border,
                backgroundColor: pressed ? colors.surface2 : colors.surface0,
                gap: 2,
              })}
            >
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600", flex: 1 }}>
                  {opt.letter}. {opt.label}
                </Text>
                {isRec ? (
                  <Text style={{ color: colors.accent, fontSize: 11, fontWeight: "600" }}>{m.recommended}</Text>
                ) : null}
              </View>
              {opt.consequence ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{opt.consequence}</Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>

      <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
        <TextInput
          value={customWords}
          onChangeText={setCustomWords}
          placeholder={m.customReplyPlaceholder}
          placeholderTextColor={colors.foregroundMuted}
          style={{
            flex: 1,
            color: colors.foreground,
            backgroundColor: colors.surface0,
            borderWidth: 1,
            borderColor: colors.border,
            borderRadius: 8,
            paddingHorizontal: 10,
            paddingVertical: 7,
            fontSize: 12,
          }}
        />
        <Pressable
          disabled={submit.isPending || !customWords.trim()}
          accessibilityRole="button"
          onPress={() => submit.mutate({ choice: "custom", words: customWords.trim() })}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 8,
            backgroundColor: customWords.trim() ? colors.accent : colors.surface2,
          }}
        >
          <Text
            style={{
              color: customWords.trim() ? colors.accentForeground : colors.foregroundMuted,
              fontSize: 12,
              fontWeight: "600",
            }}
          >
            {m.sendReply}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
