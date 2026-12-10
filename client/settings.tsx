import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import { SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import React from "react";
import { Text, View } from "react-native";
import { LANGUAGE_OPTIONS, progressSettings, type LanguagePreference } from "../shared/contracts";
import type { QuestionMode } from "../shared/model";
import { useMessages } from "./i18n";

const STALE_OPTIONS = ["0", "10", "20", "30", "60"] as const;

export function ProgressSettingsScreen({ theme }: PluginSurfaceProps) {
  const m = useMessages();
  const settings = useSettings(progressSettings);

  if (settings.status !== "ready") {
    return (
      <View style={{ padding: 16 }}>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 13 }}>{m.loading}</Text>
      </View>
    );
  }

  const { values, revision, saving, saveError } = settings;

  const questionOptions: Array<{ value: QuestionMode; label: string }> = [
    { value: "stop", label: m.modeStop },
    { value: "work_around", label: m.modeWorkAround },
    { value: "keep_building", label: m.modeKeepBuilding },
  ];

  const staleOptions = STALE_OPTIONS.map((v) => ({
    value: v,
    label: v === "0" ? m.staleOff : m.staleMinsOption(Number(v)),
  }));

  const languageOptions: Array<{ value: LanguagePreference; label: string }> = LANGUAGE_OPTIONS.map((v) => ({
    value: v,
    label: v === "auto" ? m.languageAuto : v === "zh-CN" ? "简体中文" : "English",
  }));

  return (
    <View style={{ gap: 20 }}>
      <SettingsSection title={m.sectionQuestions}>
        <SettingsCard>
          <SettingsSelect
            label={m.questionModeLabel}
            hint={m.questionModeHint}
            value={values.questionMode}
            options={questionOptions}
            disabled={saving}
            error={saveError}
            onValueChange={(questionMode) => void settings.save({ ...values, questionMode }, revision)}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={m.sectionStale}>
        <SettingsCard>
          <SettingsSelect
            label={m.staleMinutesLabel}
            hint={m.staleMinutesHint}
            value={String(values.staleMinutes)}
            options={staleOptions}
            disabled={saving}
            error={saveError}
            onValueChange={(next) => void settings.save({ ...values, staleMinutes: Number(next) }, revision)}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={m.sectionDisplay}>
        <SettingsCard>
          <SettingsSwitch
            label={m.autoOpenLabel}
            hint={m.autoOpenHint}
            value={values.autoOpenOnNewSession}
            disabled={saving}
            error={saveError}
            onValueChange={(autoOpenOnNewSession) =>
              void settings.save({ ...values, autoOpenOnNewSession }, revision)
            }
          />
          <SettingsSelect
            label={m.languageLabel}
            hint={m.languageHint}
            value={values.language}
            options={languageOptions}
            disabled={saving}
            error={saveError}
            onValueChange={(language) => void settings.save({ ...values, language }, revision)}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
