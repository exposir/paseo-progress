import assert from "node:assert/strict";
import test from "node:test";
import { createAutoOpenTracker } from "../shared/auto-open.ts";

test("auto-open ignores pre-existing workspaces, agents, and tabs after seed", () => {
  const tracker = createAutoOpenTracker();
  tracker.seed({
    workspaceIds: ["ws-1"],
    agents: [{ id: "agt-1", workspaceId: "ws-1" }],
    tabsByWorkspace: new Map([
      [
        "ws-1",
        [
          { id: "tab-agent-1", panelId: "paseo/agent", params: { agentId: "agt-1" } },
          { id: "tab-draft-0", panelId: "paseo/draft", params: {} },
        ],
      ],
    ]),
  });

  assert.equal(tracker.onWorkspaceUpsert("ws-1"), false);
  assert.equal(tracker.onAgentUpsert({ id: "agt-1", workspaceId: "ws-1" }), false);
  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-1", [
      { id: "tab-agent-1", panelId: "paseo/agent", params: { agentId: "agt-1" } },
      { id: "tab-draft-0", panelId: "paseo/draft", params: {} },
    ]),
    false,
  );
});

test("auto-open triggers once for a newly created workspace and deduplicates repeated upserts", () => {
  const tracker = createAutoOpenTracker();
  tracker.seed({ workspaceIds: ["ws-1"], agents: [] });

  assert.equal(
    tracker.onWorkspaceUpsert("ws-2", [{ id: "tab-init", panelId: "paseo/draft", params: {} }]),
    true,
  );
  assert.equal(tracker.onWorkspaceUpsert("ws-2"), false);
  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-2", [{ id: "tab-init", panelId: "paseo/draft", params: {} }]),
    false,
  );
});

test("auto-open triggers on new draft tab and does not re-open when draft converts to agent", () => {
  const tracker = createAutoOpenTracker();
  tracker.seed({
    workspaceIds: ["ws-1"],
    agents: [{ id: "agt-old", workspaceId: "ws-1" }],
    tabsByWorkspace: new Map([
      ["ws-1", [{ id: "tab-old", panelId: "paseo/agent", params: { agentId: "agt-old" } }]],
    ]),
  });

  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-1", [
      { id: "tab-old", panelId: "paseo/agent", params: { agentId: "agt-old" } },
      { id: "tab-draft-1", panelId: "paseo/draft", params: {} },
    ]),
    true,
  );

  // Daemon emits agent upsert slightly before the draft tab transitions to paseo/agent.
  assert.equal(tracker.onAgentUpsert({ id: "agt-new", workspaceId: "ws-1" }), false);

  // Draft tab reuses the same tabId when becoming the live agent tab.
  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-1", [
      { id: "tab-old", panelId: "paseo/agent", params: { agentId: "agt-old" } },
      { id: "tab-draft-1", panelId: "paseo/agent", params: { agentId: "agt-new" } },
    ]),
    false,
  );

  // Subsequent agent updates never re-trigger.
  assert.equal(tracker.onAgentUpsert({ id: "agt-new", workspaceId: "ws-1" }), false);
});

test("auto-open ignores paseo/new_tab until it becomes a draft session", () => {
  const tracker = createAutoOpenTracker();
  tracker.seed({ workspaceIds: ["ws-1"], agents: [] });

  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-1", [{ id: "tab-1", panelId: "paseo/new_tab", params: {} }]),
    false,
  );
  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-1", [{ id: "tab-1", panelId: "paseo/draft", params: {} }]),
    true,
  );
  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-1", [{ id: "tab-1", panelId: "paseo/draft", params: {} }]),
    false,
  );
});

test("auto-open triggers for direct foreground agent creation even if an unrelated draft tab is open", () => {
  const tracker = createAutoOpenTracker();
  tracker.seed({ workspaceIds: ["ws-1"], agents: [] });

  // Open an unrelated draft tab first.
  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-1", [{ id: "tab-draft", panelId: "paseo/draft", params: {} }]),
    true,
  );

  // A separate foreground agent created externally (e.g. CLI) arrives via agent_update then opens its own tab.
  assert.equal(tracker.onAgentUpsert({ id: "agt-cli", workspaceId: "ws-1" }), false);
  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-1", [
      { id: "tab-draft", panelId: "paseo/draft", params: {} },
      { id: "tab-cli", panelId: "paseo/agent", params: { agentId: "agt-cli" } },
    ]),
    true,
  );
});

test("auto-open triggers directly on agent upsert when no draft tab is active and ignores duplicates", () => {
  const tracker = createAutoOpenTracker();
  tracker.seed({ workspaceIds: ["ws-1"], agents: [] });

  assert.equal(tracker.onAgentUpsert({ id: "agt-direct", workspaceId: "ws-1" }), true);
  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-1", [
      { id: "tab-direct", panelId: "paseo/agent", params: { agentId: "agt-direct" } },
    ]),
    false,
  );
});

test("auto-open ignores background agents, subagents, archived agents, and reopened old agents", () => {
  const tracker = createAutoOpenTracker();
  tracker.seed({
    workspaceIds: ["ws-1"],
    agents: [{ id: "agt-old", workspaceId: "ws-1" }],
    tabsByWorkspace: new Map([["ws-1", []]]),
  });

  assert.equal(tracker.onAgentUpsert({ id: "agt-bg", workspaceId: "ws-1", background: true }), false);
  assert.equal(
    tracker.onAgentUpsert({ id: "agt-child", workspaceId: "ws-1", parentAgentId: "agt-old" }),
    false,
  );
  assert.equal(
    tracker.onAgentUpsert({ id: "agt-archived", workspaceId: "ws-1", archivedAt: "2026-01-01T00:00:00Z" }),
    false,
  );

  // Re-opening a previously closed old agent tab from the sidebar should not hijack Explorer.
  assert.equal(
    tracker.onWorkspaceTabsChanged("ws-1", [
      { id: "tab-reopened", panelId: "paseo/agent", params: { agentId: "agt-old" } },
    ]),
    false,
  );
});

test("auto-open respects enabled switch without retroactively firing for sessions seen while disabled", () => {
  const tracker = createAutoOpenTracker({ enabled: false });
  tracker.seed({ workspaceIds: ["ws-1"], agents: [] });

  assert.equal(tracker.onWorkspaceUpsert("ws-2"), false);
  assert.equal(tracker.onAgentUpsert({ id: "agt-while-off", workspaceId: "ws-1" }), false);

  tracker.setEnabled(true);
  assert.equal(tracker.onWorkspaceUpsert("ws-2"), false);
  assert.equal(tracker.onAgentUpsert({ id: "agt-while-off", workspaceId: "ws-1" }), false);
  assert.equal(tracker.onAgentUpsert({ id: "agt-after-on", workspaceId: "ws-1" }), true);
});

test("auto-open ignores background/internal/archiving workspaces and unseeded items predating startup", () => {
  const startedAtMs = Date.parse("2026-12-10T03:30:00.000Z");
  const tracker = createAutoOpenTracker({ startedAtMs });
  tracker.seed({ workspaceIds: [], agents: [] });

  assert.equal(
    tracker.onWorkspaceUpsert({ id: "ws-bg", background: true, createdAt: "2026-12-10T03:31:00.000Z" }),
    false,
  );
  assert.equal(
    tracker.onWorkspaceUpsert({ id: "ws-internal", internal: true, createdAt: "2026-12-10T03:31:00.000Z" }),
    false,
  );
  assert.equal(
    tracker.onWorkspaceUpsert({
      id: "ws-archiving",
      archivingAt: "2026-12-10T03:31:00.000Z",
      createdAt: "2026-12-10T03:31:00.000Z",
    }),
    false,
  );
  assert.equal(
    tracker.onWorkspaceUpsert({ id: "ws-old-page2", createdAt: "2026-12-09T01:00:00.000Z" }),
    false,
  );
  assert.equal(
    tracker.onAgentUpsert({ id: "agt-old-page2", workspaceId: "ws-old-page2", createdAt: "2026-12-09T01:00:00.000Z" }),
    false,
  );

  // Fresh workspace created after startup triggers auto-open.
  assert.equal(
    tracker.onWorkspaceUpsert({ id: "ws-fresh", createdAt: "2026-12-10T03:30:05.000Z" }),
    true,
  );
});
