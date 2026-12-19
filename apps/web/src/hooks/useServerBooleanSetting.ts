import { type ServerSettingsPatch } from "@synara/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "~/i18n";
import { serverQueryKeys, serverSettingsQueryOptions } from "~/lib/serverReactQuery";
import {
  ensureNativeApi,
  onNativeApiServerCapabilitiesChange,
  readNativeApiServerCapability,
} from "~/nativeApi";
import { toastManager } from "~/components/ui/toast";
import { settleAfter } from "~/lib/settle";

const subscribe = (listener: () => void) => onNativeApiServerCapabilitiesChange(listener);
const unavailable = () => false;

export interface ServerBooleanSettingState {
  readonly supported: boolean;
  readonly enabled: boolean;
  readonly ready: boolean;
  readonly setEnabled: (enabled: boolean) => Promise<boolean>;
}

type BooleanSettingKey = {
  [Key in keyof ServerSettingsPatch]-?: NonNullable<ServerSettingsPatch[Key]> extends boolean
    ? Key
    : never;
}[keyof ServerSettingsPatch] &
  string;

/** A server-side on/off setting gated on a server capability, with one write in flight at a time. */
export function useServerBooleanSetting(input: {
  readonly key: BooleanSettingKey;
  readonly capability: string;
  readonly errorTitleKey: string;
}): ServerBooleanSettingState {
  const { t } = useTranslation();
  const supported = useSyncExternalStore(
    subscribe,
    () => readNativeApiServerCapability(input.capability),
    unavailable,
  );
  const queryClient = useQueryClient();
  const settings = useQuery(serverSettingsQueryOptions());
  const mutationInFlight = useRef(false);
  const [pending, setPending] = useState(false);

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      if (mutationInFlight.current) return false;
      mutationInFlight.current = true;
      setPending(true);
      return settleAfter(
        async () => {
          try {
            const next = await ensureNativeApi().server.updateSettings({
              [input.key]: enabled,
            } as ServerSettingsPatch);
            queryClient.setQueryData(serverQueryKeys.settings(), next);
            return true;
          } catch (error) {
            toastManager.add({
              type: "error",
              title: t(input.errorTitleKey),
              description: error instanceof Error ? error.message : undefined,
            });
            await queryClient
              .invalidateQueries({ queryKey: serverQueryKeys.settings() })
              .catch(() => undefined);
            return false;
          }
        },
        () => {
          mutationInFlight.current = false;
          setPending(false);
        },
      );
    },
    [input.errorTitleKey, input.key, queryClient, t],
  );

  return {
    supported,
    enabled: (settings.data as Record<string, unknown> | undefined)?.[input.key] === true,
    ready: settings.data !== undefined && !pending,
    setEnabled,
  };
}
