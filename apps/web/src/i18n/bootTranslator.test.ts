import { describe, expect, it } from "vitest";
import commonCatalog from "../../../../packages/shared/src/locales/en/common.json";
import latticeCatalog from "../../../../packages/shared/src/locales/en/lattice.json";

import { t as bootTranslate } from "./bootTranslator";

const EXPECTED_KEYS = [
  "signedOutSynara",
  "sessionClosed",
  "thisBrowserNoLongerControlsSynara",
  "theSessionAndItsLiveConnectionsWereRevokedTo",
  "pairingFailedSynara",
  "securePairingInterrupted",
  "thisPairingLinkCouldNotBeUsed",
  "theLinkMayBeIncompleteExpiredOrAlreadyUsed",
] as const;

describe("bootTranslator", () => {
  it("keeps bootstrap English fallback copy in sync with the shared common catalog", () => {
    for (const key of EXPECTED_KEYS) {
      expect(bootTranslate(`common:${key}`)).toBe(commonCatalog[key]);
    }
    for (const key of [
      "connectionRecoveryStoppedReloadTheAppAnd",
      "messageDeliveryCouldNotBeCheckedReconnect",
    ] as const) {
      expect(bootTranslate(`lattice:${key}`)).toBe(latticeCatalog[key]);
    }
  });
});
