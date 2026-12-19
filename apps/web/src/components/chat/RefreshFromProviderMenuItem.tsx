// FILE: RefreshFromProviderMenuItem.tsx
// Purpose: Lattice's history menu item that adds to an Antigravity chat the turns its agy
//          conversation gained outside Lattice, such as in the agy CLI.
// Layer: Chat presentation
// Depends on: orchestration.refreshThreadFromProvider.
//
// Antigravity keeps one conversation per chat that `agy` can continue in a terminal; the
// chat only shows what Lattice sent and received, so turns made there need this refresh.

import type { ThreadId } from "@synara/contracts";

import { useTranslation } from "~/i18n";
import { RefreshCwIcon } from "~/lib/icons";
import { ensureNativeApi } from "~/nativeApi";
import { MenuItem, MenuSeparator } from "../ui/menu";
import { toastManager } from "../ui/toast";

export function RefreshFromProviderMenuItem(props: {
  threadId: ThreadId;
  /** A turn is starting or running; the agent's conversation is still changing. */
  turnRunning: boolean;
}) {
  const { t } = useTranslation();
  const { threadId, turnRunning } = props;

  const refresh = () => {
    ensureNativeApi()
      .orchestration.refreshThreadFromProvider({ threadId })
      .then(
        (result) => {
          toastManager.add({
            type: "success",
            title:
              result.status === "updated"
                ? t("lattice:refreshFromAntigravityAdded", { count: result.addedMessageCount })
                : t("lattice:refreshFromAntigravityUpToDate"),
          });
        },
        (error: unknown) => {
          toastManager.add({
            type: "error",
            title: t("lattice:refreshFromAntigravityFailed"),
            description: error instanceof Error ? error.message : String(error),
          });
        },
      );
  };

  return (
    <>
      <MenuSeparator />
      <MenuItem data-testid="refresh-from-provider" disabled={turnRunning} onClick={refresh}>
        <RefreshCwIcon className="size-3.5 shrink-0 self-start mt-0.5 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span>{t("lattice:refreshFromAntigravity")}</span>
          <span className="text-ui-xs whitespace-normal text-muted-foreground">
            {turnRunning
              ? t("lattice:refreshFromAntigravityTurnRunning")
              : t("lattice:refreshFromAntigravityHint")}
          </span>
        </span>
      </MenuItem>
    </>
  );
}
