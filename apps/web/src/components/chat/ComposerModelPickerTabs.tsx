import { providerAccountNeedsSignIn } from "~/lib/providerSetupStatus";
import {
  type ProviderInstanceId,
  type ProviderKind,
  type ServerProviderStatus,
} from "@synara/contracts";
import { type CSSProperties, type ReactNode } from "react";

import { PlusIcon, StarFilledIcon } from "~/lib/icons";
import { localizeProviderStatusMessage } from "~/lib/providerStatusMessages";
import { cn } from "~/lib/utils";
import { PROVIDER_ICON_COMPONENT_BY_PROVIDER } from "../ProviderIcon";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  normalizeProviderAccentColor,
  providerAccountIdentityLabel,
  providerAccountQualifiedLabel,
} from "~/lib/providerInstancePresentation";
import { ProviderAccountDot } from "../ProviderAccountMark";
import { SurfaceTabStrip } from "./chatHeaderControls";
import { type ComposerModelPickerTab, STARRED_TAB } from "./ComposerModelPicker.logic";
import {
  findProviderStatusForInstance,
  type ProviderModelPickerInstance,
  resolveLiveProviderAvailability,
} from "./ProviderModelPicker";
import { t, useTranslation } from "~/i18n";

function PickerTabButton(props: {
  label: string;
  tab?: boolean;
  tooltip?: string;
  active: boolean;
  disabled?: boolean;
  accentColor?: string | undefined;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            role={props.tab === false ? undefined : "tab"}
            aria-label={props.label}
            aria-selected={props.tab === false ? undefined : props.active}
            {...(props.active ? { "data-surface-tab-active": "" } : {})}
            // Not the native `disabled`: a disabled button swallows the hover that shows why the tab is closed.
            aria-disabled={props.disabled ?? false}
            className={cn(
              "relative flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-1.5 text-[var(--color-text-foreground-tertiary)] outline-none transition-colors hover:bg-[var(--color-background-button-secondary-hover)] hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring/60 aria-disabled:cursor-default aria-disabled:hover:bg-transparent aria-disabled:hover:text-[var(--color-text-foreground-tertiary)]",
              props.active &&
                "text-foreground after:absolute after:inset-x-1.5 after:-bottom-1 after:h-0.5 after:rounded-full after:bg-[var(--tab-accent,var(--color-text-accent,currentColor))]",
            )}
            style={
              props.accentColor
                ? ({ "--tab-accent": props.accentColor } as CSSProperties)
                : undefined
            }
            onClick={() => {
              if (!props.disabled) props.onSelect();
            }}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="top" variant="picker">
        {props.tooltip ?? props.label}
      </TooltipPopup>
    </Tooltip>
  );
}

export type ComposerModelPickerProviderTab = {
  provider: ProviderKind;
  instanceId: ProviderInstanceId;
  label: string;
  name: string | null;
  dotted: boolean;
  accentColor?: string | undefined;
  identity: string | null;
  unavailableLabel: string | null;
  blocked: boolean;
  setupMessage: string | null;
  /** The account's status while its provider runtime still has to be installed. */
  runtimeInstallStatus: ServerProviderStatus | null;
  /** The setup still owed is a sign-in, which the picker can start in place. */
  needsSignIn: boolean;
};

// Why an enabled account cannot run, phrased for its tab tooltip.
function describeUnavailableAccount(
  translate: typeof t,
  label: string,
  status: ServerProviderStatus,
  message: string | undefined,
): string {
  const summary =
    status.status === "error" || !status.available
      ? translate("lattice:unavailable", { account: label })
      : status.status === "warning"
        ? translate("lattice:limited", { account: label })
        : translate("lattice:notReady", { account: label });
  return [summary, message].filter(Boolean).join(" ");
}

function resolveAccountTabState(input: {
  translate: typeof t;
  label: string;
  status: ServerProviderStatus | undefined;
  lockedToSibling: boolean;
}): Pick<
  ComposerModelPickerProviderTab,
  "unavailableLabel" | "blocked" | "setupMessage" | "runtimeInstallStatus" | "needsSignIn"
> {
  const { translate, label, status } = input;
  if (input.lockedToSibling) {
    return {
      unavailableLabel: t("lattice:isUnavailableInThisThreadStartA", { account: label }),
      blocked: true,
      setupMessage: null,
      runtimeInstallStatus: null,
      needsSignIn: false,
    };
  }
  if (!resolveLiveProviderAvailability(status).disabled) {
    return {
      unavailableLabel: null,
      blocked: false,
      setupMessage: null,
      runtimeInstallStatus: null,
      needsSignIn: false,
    };
  }
  if (!status) {
    return {
      unavailableLabel: t("lattice:checking", { account: label }),
      blocked: true,
      setupMessage: null,
      runtimeInstallStatus: null,
      needsSignIn: false,
    };
  }
  const trimmedMessage = status.message?.trim();
  const message =
    trimmedMessage === undefined ? undefined : localizeProviderStatusMessage(t, trimmedMessage);
  const needsSignIn = providerAccountNeedsSignIn({ status, enabled: status.enabled !== false });
  return {
    unavailableLabel: describeUnavailableAccount(t, label, status, message),
    blocked: false,
    setupMessage: needsSignIn
      ? t("lattice:signInHereNoTerminalNeeded")
      : status.authStatus === "unauthenticated"
        ? t("lattice:openProviderSetupToSignInTo")
        : (message ?? t("settings:providerUnavailableNow", { provider: label })),
    runtimeInstallStatus: status.runtimeInstall ? status : null,
    needsSignIn,
  };
}

export function resolveComposerModelPickerProviderTabs(input: {
  translate: typeof t;
  options: ReadonlyArray<{ value: ProviderKind; label: string }>;
  providers: ReadonlyArray<ServerProviderStatus> | undefined;
  providerInstances?: ReadonlyArray<ProviderModelPickerInstance> | undefined;
  lockedInstanceId?: ProviderInstanceId | null | undefined;
}): ComposerModelPickerProviderTab[] {
  return input.options.flatMap((option) => {
    const accounts = (input.providerInstances ?? []).filter(
      (instance) => instance.enabled && instance.provider === option.value,
    );
    const hasSiblingAccounts = accounts.length > 1;
    const tabs =
      accounts.length > 0
        ? accounts.map((account) => ({
            instanceId: account.instanceId,
            label: hasSiblingAccounts
              ? providerAccountQualifiedLabel(option.label, account.label)
              : account.isDefault
                ? option.label
                : account.label,
            name: hasSiblingAccounts ? account.label : null,
            dotted: hasSiblingAccounts && !account.isDefault,
            accentColor: account.accentColor,
          }))
        : [
            {
              instanceId: option.value,
              label: option.label,
              name: null,
              dotted: false,
              accentColor: undefined,
            },
          ];
    return tabs.map((tab) => {
      const status = findProviderStatusForInstance({
        providers: input.providers,
        provider: option.value,
        instanceId: tab.instanceId,
      });
      const state = resolveAccountTabState({
        translate: input.translate,
        label: tab.label,
        status,
        lockedToSibling:
          input.lockedInstanceId != null && tab.instanceId !== input.lockedInstanceId,
      });
      return {
        provider: option.value,
        instanceId: tab.instanceId,
        label: tab.label,
        name: tab.name,
        dotted: tab.dotted,
        accentColor: tab.accentColor,
        identity: providerAccountIdentityLabel(status),
        unavailableLabel: state.unavailableLabel,
        blocked: state.blocked,
        setupMessage: state.setupMessage,
        runtimeInstallStatus: state.runtimeInstallStatus,
        needsSignIn: state.needsSignIn,
      };
    });
  });
}

export function ComposerModelPickerTabs(props: {
  tab: ComposerModelPickerTab;
  providerTabs: ReadonlyArray<ComposerModelPickerProviderTab>;
  onTabChange: (tab: ComposerModelPickerTab) => void;
  onAddProviders?: (() => void) | undefined;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex shrink-0 items-center gap-0.5 border-b border-border p-1.5">
      <SurfaceTabStrip
        role="tablist"
        aria-label={t("chat:modelSources")}
        activeKey={props.tab}
        className="-my-1 flex-1 gap-0.5 py-1"
      >
        <PickerTabButton
          label={t("chat:starred")}
          active={props.tab === STARRED_TAB}
          onSelect={() => props.onTabChange(STARRED_TAB)}
        >
          <StarFilledIcon aria-hidden="true" className="size-3.5" />
        </PickerTabButton>
        {props.providerTabs.map((providerTab) => {
          const TabIcon = PROVIDER_ICON_COMPONENT_BY_PROVIDER[providerTab.provider];
          return (
            <PickerTabButton
              key={providerTab.instanceId}
              label={providerTab.label}
              tooltip={
                providerTab.unavailableLabel ??
                (providerTab.identity
                  ? `${providerTab.label} · ${providerTab.identity}`
                  : providerTab.label)
              }
              active={props.tab === providerTab.instanceId}
              disabled={providerTab.blocked}
              accentColor={normalizeProviderAccentColor(providerTab.accentColor)}
              onSelect={() => props.onTabChange(providerTab.instanceId)}
            >
              <TabIcon
                aria-hidden="true"
                className={cn(
                  "size-4 text-foreground",
                  providerTab.unavailableLabel !== null && "opacity-40",
                )}
              />
              <ProviderAccountDot
                accentColor={providerTab.accentColor}
                always={providerTab.dotted}
                className="absolute top-0.5 left-4.5"
              />
              {providerTab.name && props.tab === providerTab.instanceId ? (
                <span className="max-w-20 truncate text-ui-sm">{providerTab.name}</span>
              ) : null}
            </PickerTabButton>
          );
        })}
      </SurfaceTabStrip>
      {props.onAddProviders ? (
        <PickerTabButton
          label={t("chat:addProviders2")}
          tab={false}
          active={false}
          onSelect={props.onAddProviders}
        >
          <PlusIcon aria-hidden="true" className="size-3.5" />
        </PickerTabButton>
      ) : null}
    </div>
  );
}
