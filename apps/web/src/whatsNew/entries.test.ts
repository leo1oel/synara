import { archivedRelease } from "@synara/shared/releaseHistory";
import { describe, expect, it } from "vitest";

import { WHATS_NEW_ENTRIES } from "./entries";

describe("WHATS_NEW_ENTRIES", () => {
  it("leaves out upstream's Storage notes and keeps the rest of 2.4.2", () => {
    const shown = WHATS_NEW_ENTRIES.find((entry) => entry.version === "2.4.2");
    const upstream = archivedRelease("2.4.2");

    expect(shown?.features.map((feature) => feature.title)).not.toContain(
      "See where your disk space goes",
    );
    expect(
      WHATS_NEW_ENTRIES.flatMap((entry) => entry.features).filter((feature) =>
        `${feature.description} ${feature.details ?? ""}`.includes("Settings → Storage"),
      ),
    ).toEqual([]);
    expect(shown?.features).toHaveLength(upstream.features.length - 3);
    expect(upstream.features.map((feature) => feature.title)).toContain(
      "See where your disk space goes",
    );
  });
});
