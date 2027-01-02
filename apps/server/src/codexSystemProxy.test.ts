import { describe, expect, it } from "vitest";

import { buildCodexAppServerSpawnArgs } from "./codexAppServerManager";

describe("chat app-server system proxy", () => {
  const routes = (platform: NodeJS.Platform, env: NodeJS.ProcessEnv = {}, userConfig = "") =>
    buildCodexAppServerSpawnArgs(
      { env, authTracking: { sourceConfigSnapshot: userConfig } },
      "/codex-home",
      platform,
    ).includes("features.respect_system_proxy=true");

  it("asks for the system proxy only on macOS without a proxy variable", () => {
    expect(routes("darwin")).toBe(true);
    expect(routes("darwin", { NO_PROXY: "localhost", HTTPS_PROXY: "" })).toBe(true);
    for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "all_proxy"]) {
      expect(routes("darwin", { [name]: "http://proxy.test" }), name).toBe(false);
    }
    expect(routes("linux")).toBe(false);
    expect(routes("win32")).toBe(false);
  });

  it("keeps the user's own opt-out, which --config would otherwise override", () => {
    const off = "respect_system_proxy = false";
    const on = "respect_system_proxy = true";
    expect(routes("darwin", {}, `[features]\n${off}`)).toBe(false);
    expect(routes("darwin", {}, `profile = "p"\n[profiles.p.features]\n${off}`)).toBe(false);
    expect(
      routes("darwin", {}, `profile = "p"\n[features]\n${off}\n[profiles.p.features]\n${on}`),
    ).toBe(true);
    expect(routes("darwin", {}, `[profiles.unused.features]\n${off}`)).toBe(true);
  });
});
