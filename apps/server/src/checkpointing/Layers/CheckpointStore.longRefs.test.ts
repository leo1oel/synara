import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { MessageId, ThreadId, TurnId } from "@synara/contracts";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { ServerConfig } from "../../config.ts";
import { GitCoreLive } from "../../git/Layers/GitCore.ts";
import { CheckpointStore } from "../Services/CheckpointStore.ts";
import {
  checkpointRefForThreadMessageStart,
  checkpointRefForThreadTurn,
  checkpointRefForThreadTurnLive,
  checkpointRefForThreadTurnStart,
} from "../Utils.ts";
import { CheckpointStoreLive } from "./CheckpointStore.ts";

describe("checkpoints of a chat with long ids", () => {
  let root: string | undefined;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  it("saves every ref in a deeply placed project and leaves it readable by the user's git", async () => {
    root = mkdtempSync(join(tmpdir(), "synara-long-refs-"));
    // About as deep as a project under a long Documents path; Windows stops at 260 characters.
    const cwd = join(root, "p".repeat(Math.max(1, 110 - root.length)));
    mkdirSync(cwd);
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "core.longpaths=false", ...args], { cwd, encoding: "utf8" });
    git("init", "--quiet");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    writeFileSync(join(cwd, "main.tex"), "\\documentclass{article}\n");
    git("add", ".");
    git("commit", "--quiet", "-m", "init");

    const threadId = ThreadId.makeUnsafe(
      "lattice-compile-repair:0f8fad5b-d9cb-469f-a165-70867728950e",
    );
    const turnId = TurnId.makeUnsafe("7c9e6679-7425-40de-944b-e07fc1f90ae7");
    const live = checkpointRefForThreadTurnLive(threadId, turnId, "revision-1");
    const refs = [
      checkpointRefForThreadMessageStart(threadId, MessageId.makeUnsafe(`${threadId}:message`)),
      checkpointRefForThreadTurnStart(threadId, turnId),
      checkpointRefForThreadTurn(threadId, 1),
      live,
    ];
    const runtime = ManagedRuntime.make(
      CheckpointStoreLive.pipe(
        Layer.provide(
          GitCoreLive.pipe(
            Layer.provide(ServerConfig.layerTest(cwd, { prefix: "synara-long-refs-" })),
          ),
        ),
        Layer.provide(NodeServices.layer),
      ),
    );
    try {
      const store = await runtime.runPromise(Effect.service(CheckpointStore));
      for (const checkpointRef of refs) {
        await runtime.runPromise(store.captureCheckpoint({ cwd, checkpointRef }));
      }
      expect(git("for-each-ref", "--format=%(refname)", "refs").split("\n")).toEqual(
        expect.arrayContaining([...refs]),
      );
      git("gc", "--quiet");

      await runtime.runPromise(
        store.deleteCheckpointRefs({ cwd, checkpointRefs: [], liveThreadId: threadId }),
      );
      expect(git("for-each-ref", "--format=%(refname)", "refs")).not.toContain(live);
    } finally {
      await runtime.dispose();
    }
  });
});
