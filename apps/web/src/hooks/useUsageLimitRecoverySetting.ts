import { WS_USAGE_LIMIT_RECOVERY_CAPABILITY } from "@synara/contracts";
import { type ServerBooleanSettingState, useServerBooleanSetting } from "./useServerBooleanSetting";

export type UsageLimitRecoverySettingState = ServerBooleanSettingState;

export function useUsageLimitRecoverySetting(): UsageLimitRecoverySettingState {
  return useServerBooleanSetting({
    key: "autoResumeAfterUsageLimits",
    capability: WS_USAGE_LIMIT_RECOVERY_CAPABILITY,
    errorTitleKey: "settings:couldNotUpdateUsageLimitRecovery",
  });
}
