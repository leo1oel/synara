import { useUsageLimitAccountSwitchSetting } from "~/hooks/useUsageLimitAccountSwitchSetting";
import { useTranslation } from "~/i18n";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./SettingsPanelPrimitives";

export function UsageLimitAccountSwitchSetting() {
  const { t } = useTranslation();
  const setting = useUsageLimitAccountSwitchSetting();

  if (!setting.supported) return null;

  return (
    <SettingsRow
      id="setting-switch-account-on-usage-limits"
      title="settings:switchAccountOnUsageLimits"
      description="settings:switchAccountOnUsageLimitsDescription"
      control={
        <Switch
          checked={setting.enabled}
          disabled={!setting.ready}
          onCheckedChange={(checked) => void setting.setEnabled(Boolean(checked))}
          aria-label={t("settings:switchAccountOnUsageLimits")}
        />
      }
    />
  );
}
