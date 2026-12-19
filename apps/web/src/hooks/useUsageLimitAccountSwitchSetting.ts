import { WS_USAGE_LIMIT_ACCOUNT_SWITCH_CAPABILITY } from "@synara/contracts";
import { type ServerBooleanSettingState, useServerBooleanSetting } from "./useServerBooleanSetting";

export function useUsageLimitAccountSwitchSetting(): ServerBooleanSettingState {
  return useServerBooleanSetting({
    key: "autoSwitchAccountOnUsageLimit",
    capability: WS_USAGE_LIMIT_ACCOUNT_SWITCH_CAPABILITY,
    errorTitleKey: "settings:couldNotUpdateUsageLimitAccountSwitch",
  });
}
