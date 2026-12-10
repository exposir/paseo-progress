import type { PluginClientContext } from "@getpaseo/plugin/client";
import React from "react";
import { contributeAutoOpen } from "./client/auto-open";
import { ProgressPanel } from "./client/panel";
import { contributePills, PANEL_ID, PANEL_LOCATION } from "./client/pills";
import { ProgressSettingsScreen } from "./client/settings";

const SETTINGS_ID = "preferences";

export default function contribute(client: PluginClientContext) {
  const stopPanel = client.addWorkspacePanel({
    id: PANEL_ID,
    title: "Progress",
    icon: "ListChecks",
    locations: [PANEL_LOCATION],
    Component: (props) => (
      <ProgressPanel {...props} openSettings={() => client.openSettings(SETTINGS_ID)} />
    ),
  });

  const stopCommand = client.addCommandCenterItem({
    id: "open-progress",
    title: "Open Progress",
    icon: "ListChecks",
    keywords: ["progress", "dashboard", "steps", "elapsed", "status"],
    context: "workspace",
    onSelect({ workspaceLayout, openPanel }) {
      if (workspaceLayout) {
        workspaceLayout.open({ panelId: PANEL_ID }, { placement: { type: PANEL_LOCATION }, intent: "reveal" });
        return;
      }
      openPanel(PANEL_ID, { location: PANEL_LOCATION });
    },
  });

  const stopSettings = client.addSettingsScreen({
    id: SETTINGS_ID,
    title: "Progress",
    icon: "ListChecks",
    Component: ProgressSettingsScreen,
  });

  const stopPills = contributePills(client);
  const stopAutoOpen = contributeAutoOpen(client);

  return () => {
    stopAutoOpen();
    stopPills();
    void stopSettings();
    void stopCommand();
    void stopPanel();
  };
}
