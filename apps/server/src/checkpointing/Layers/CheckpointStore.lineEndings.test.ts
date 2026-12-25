import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, ManagedRuntime } from "effect";
import { CheckpointRef } from "@synara/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { ServerConfig } from "../../config.ts";
import { GitCoreLive } from "../../git/Layers/GitCore.ts";
import { CheckpointStore } from "../Services/CheckpointStore.ts";
import { CheckpointStoreLive } from "./CheckpointStore.ts";

const lf = (...lines: string[]) => lines.map((line) => `${line}\n`).join("");
const crlf = (...lines: string[]) => lines.map((line) => `${line}\r\n`).join("");

const BEFORE = ["intro", "old opening", "second", "third", "fourth", "end"];
const AFTER = ["intro", "agent opening", "second", "third", "fourth", "end"];

describe("line endings across an undo", () => {
  let cwd: string | undefined;
  let dispose: (() => Promise<void>) | undefined;

  afterEach(async () => {
    await dispose?.();
    if (cwd) rmSync(cwd, { recursive: true, force: true });
    cwd = dispose = undefined;
  });

  async function undoTurn(input: {
    autocrlf: "true" | "false" | "input";
    before: string;
    after?: string;
    turn?: "delete" | "rename";
    attributes?: string;
    drift?: string;
    /** Rewind as editing a sent message does, instead of undoing the turn's diff. */
    rewind?: "restore";
  }) {
    cwd = mkdtempSync(join(tmpdir(), "synara-undo-eol-"));
    const root = cwd;
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
    const file = join(root, "main.tex");
    git("init", "--quiet");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "core.autocrlf", input.autocrlf);
    if (input.attributes !== undefined) {
      writeFileSync(join(root, ".gitattributes"), input.attributes);
    }
    writeFileSync(file, input.before);
    git("add", ".");
    git("commit", "--quiet", "-m", "Initial");
    const runtime = ManagedRuntime.make(
      CheckpointStoreLive.pipe(
        Layer.provide(
          GitCoreLive.pipe(
            Layer.provide(ServerConfig.layerTest(root, { prefix: "synara-undo-eol-server-" })),
          ),
        ),
        Layer.provide(NodeServices.layer),
      ),
    );
    dispose = () => runtime.dispose();
    const range = {
      cwd: root,
      fromCheckpointRef: CheckpointRef.makeUnsafe("refs/synara-checkpoints/eol/turn/start"),
      toCheckpointRef: CheckpointRef.makeUnsafe("refs/synara-checkpoints/eol/turn/end"),
    };
    const result = await runtime.runPromise(
      Effect.gen(function* () {
        const store = yield* CheckpointStore;
        yield* store.captureCheckpoint({ cwd: root, checkpointRef: range.fromCheckpointRef });
        if (input.turn === "delete") unlinkSync(file);
        else if (input.turn === "rename") renameSync(file, join(root, "renamed.tex"));
        else writeFileSync(file, input.after ?? "");
        yield* store.captureCheckpoint({ cwd: root, checkpointRef: range.toCheckpointRef });
        if (input.drift !== undefined) writeFileSync(file, input.drift);
        return input.rewind === "restore"
          ? yield* store.restoreCheckpoint({ cwd: root, checkpointRef: range.fromCheckpointRef })
          : yield* store.reverseCheckpointDiff(range);
      }),
    );
    return { result, text: readFileSync(file, "utf8") };
  }

  // Git for Windows turns core.autocrlf on for the whole machine.
  describe.each(["true", "input"] as const)("with core.autocrlf=%s", (autocrlf) => {
    it.each([
      ["LF", lf],
      ["CRLF", crlf],
    ])("keeps a %s file as it was", async (_, eol) => {
      const { text } = await undoTurn({ autocrlf, before: eol(...BEFORE), after: eol(...AFTER) });
      expect(text).toBe(eol(...BEFORE));
    });
  });

  it.each([
    ["LF", lf],
    ["CRLF", crlf],
  ])("keeps a %s file as it was when the undo has to merge", async (_, eol) => {
    const drifted = ["intro", "agent opening, then edited", "second", "third", "fourth", "end"];
    const { result, text } = await undoTurn({
      autocrlf: "true",
      before: eol(...BEFORE),
      after: eol(...AFTER),
      drift: eol(...drifted),
    });
    expect(result).toEqual({ conflictedPaths: ["main.tex"] });
    expect(text).toContain(eol("old opening"));
    expect(text.split(eol("")).join("")).not.toMatch(/[\r\n]/);
  });

  describe.each(["delete", "rename"] as const)("when the turn did a %s", (turn) => {
    it.each([
      ["LF", "true", lf],
      ["CRLF", "false", crlf],
    ] as const)("brings a %s file back byte for byte, autocrlf=%s", async (_, autocrlf, eol) => {
      const { text } = await undoTurn({ autocrlf, turn, before: eol(...BEFORE) });
      expect(text).toBe(eol(...BEFORE));
    });
  });

  // autocrlf=true stores a CRLF file as LF, so the checkpoint has no CRLF to restore.
  it("brings a deleted CRLF file that the checkpoint stored as LF back as LF", async () => {
    const { text } = await undoTurn({ autocrlf: "true", turn: "delete", before: crlf(...BEFORE) });
    expect(text).toBe(lf(...BEFORE));
  });

  it("leaves a deleted eol=crlf file as CRLF", async () => {
    const { text } = await undoTurn({
      autocrlf: "true",
      turn: "delete",
      attributes: "*.tex text eol=crlf\n",
      before: crlf(...BEFORE),
    });
    expect(text).toBe(crlf(...BEFORE));
  });

  it("restores the old endings when the turn itself changed them", async () => {
    const { text } = await undoTurn({
      autocrlf: "false",
      before: lf(...BEFORE),
      after: crlf(...AFTER),
    });
    expect(text).toBe(lf(...BEFORE));
  });

  describe("when editing a sent message rewinds the files", () => {
    it.each([
      ["LF", "true", lf],
      ["CRLF", "true", crlf],
      ["CRLF", "input", crlf],
    ] as const)("keeps a %s file as it was, autocrlf=%s", async (_, autocrlf, eol) => {
      const { text } = await undoTurn({
        autocrlf,
        rewind: "restore",
        before: eol(...BEFORE),
        after: eol(...AFTER),
      });
      expect(text).toBe(eol(...BEFORE));
    });

    it("brings a deleted LF file back as LF", async () => {
      const { text } = await undoTurn({
        autocrlf: "true",
        rewind: "restore",
        turn: "delete",
        before: lf(...BEFORE),
      });
      expect(text).toBe(lf(...BEFORE));
    });

    it("restores the old endings when the turn itself changed them", async () => {
      const { text } = await undoTurn({
        autocrlf: "false",
        rewind: "restore",
        before: crlf(...BEFORE),
        after: lf(...AFTER),
      });
      expect(text).toBe(crlf(...BEFORE));
    });
  });
});
