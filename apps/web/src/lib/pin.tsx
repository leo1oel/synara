import type { SVGProps } from "react";
import { t } from "~/i18n";
import { PinFilledIcon, PinIcon } from "./icons";

export function pinActionLabel(target: string, pinned: boolean): string {
  return pinned ? t("lattice:unpin", { target }) : t("lattice:pin", { target });
}

export function PinStatusIcon({ pinned, ...props }: SVGProps<SVGSVGElement> & { pinned: boolean }) {
  const Icon = pinned ? PinFilledIcon : PinIcon;
  return <Icon {...props} />;
}
