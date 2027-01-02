import assert from "node:assert/strict";

import { describe, it } from "vitest";

import {
  codexCliBlockedAtLaunchMessage,
  isCodexCliVersionSupported,
  MINIMUM_CODEX_CLI_VERSION,
  minimumCodexCliVersion,
} from "./codexCliVersion.ts";

describe("codexCliVersion", () => {
  it("requires a release macOS will run there, and CODEX_SQLITE_HOME support elsewhere", () => {
    assert.equal(minimumCodexCliVersion("darwin"), "0.132.0");
    assert.equal(minimumCodexCliVersion("linux"), "0.105.0");
    assert.equal(minimumCodexCliVersion("win32"), "0.105.0");
    assert.equal(isCodexCliVersionSupported(`${MINIMUM_CODEX_CLI_VERSION}-alpha.22`), false);
    assert.equal(isCodexCliVersionSupported(MINIMUM_CODEX_CLI_VERSION), true);
  });

  it("asks for an update only when macOS blocked the launch", () => {
    const trashed = "Error: spawn /a b/vendor/aarch64-apple-darwin/codex/codex ENOENT";
    for (const failure of ["SIGKILL", trashed]) {
      assert.match(codexCliBlockedAtLaunchMessage(failure, "darwin") ?? "", /v0\.132\.0 or newer/);
      assert.equal(codexCliBlockedAtLaunchMessage(failure, "linux"), null);
    }
    assert.equal(codexCliBlockedAtLaunchMessage("error: unknown flag", "darwin"), null);
  });
});
