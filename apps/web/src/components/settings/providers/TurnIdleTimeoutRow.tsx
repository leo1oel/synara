// FILE: TurnIdleTimeoutRow.tsx
// Purpose: The "Turn inactivity timeout" settings row shared by the Providers panel and
//          Lattice's providers panel, so both read and write the same choices.

import { TURN_IDLE_TIMEOUT_CHOICES } from "@synara/contracts";

import type { AppSettings } from "~/appSettings";
import { useTranslation } from "~/i18n";

import { SelectItem } from "../../ui/select";
import { SettingsSelectControl } from "../SettingControls";
import { SettingsRow } from "../SettingsPanelPrimitives";

export function TurnIdleTimeoutRow(props: {
  /** Anchor for settings search; the Lattice panel keeps one, the upstream panel has none. */
  id?: string;
  value: AppSettings["turnIdleTimeout"];
  onChange: (value: AppSettings["turnIdleTimeout"]) => void;
}) {
  const { t } = useTranslation();
  const label = (value: string) =>
    value === "default"
      ? t("settings:turnIdleDefault")
      : value === "off"
        ? t("settings:turnIdleOff")
        : value;
  return (
    <SettingsRow
      {...(props.id ? { id: props.id } : {})}
      title="settings:turnIdleTimeout"
      description="settings:turnIdleTimeoutHelp"
      control={
        <SettingsSelectControl
          value={props.value}
          ariaLabel={t("settings:turnIdleTimeout")}
          valueContent={label(props.value)}
          onValueChange={(next) => {
            const value = TURN_IDLE_TIMEOUT_CHOICES.find((item) => item === next);
            if (value) props.onChange(value);
          }}
        >
          {TURN_IDLE_TIMEOUT_CHOICES.map((value) => (
            <SelectItem key={value} value={value}>
              {label(value)}
            </SelectItem>
          ))}
        </SettingsSelectControl>
      }
    />
  );
}
