import { spawnSync } from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, ProjectId, type GitHubProjectProvisionInput } from "@synara/contracts";
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, PlatformError } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ServerConfig } from "../config";
import { GitCommandError, GitHubCliError } from "../git/Errors";
import { GitCoreLive } from "../git/Layers/GitCore";
import { GitCore, type GitCoreShape } from "../git/Services/GitCore";
import type { GitHubCliShape } from "../git/Services/GitHubCli";
import {
  GitHubProjectProvisioningError,
  makeGitHubProjectProvisioner,
} from "./githubProjectProvisioning";

function makeInput(destinationParent: string): GitHubProjectProvisionInput {
  return {
    operationId: "operation-1",
    repository: "openai/codex",
    destinationParent,
    directoryName: "codex",
    commandId: CommandId.makeUnsafe("command-1"),
    projectId: ProjectId.makeUnsafe("project-1"),
    newProjectSpaceId: null,
    defaultModelSelection: { provider: "codex", model: "gpt-5" },
    createdAt: "2026-08-04T00:00:00.000Z",
  };
}

function unavailableGitHubCli(): GitHubCliShape {
  return {
    getViewerLogin: () =>
      Effect.fail(
        new GitHubCliError({
          operation: "getViewerLogin",
          detail: "GitHub CLI is not installed.",
          reason: "not-installed",
        }),
      ),
  } as unknown as GitHubCliShape;
}

const GitCoreTestLayer = Layer.mergeAll(
  NodeServices.layer,
  GitCoreLive.pipe(
    Layer.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "synara-provision-git-config-" }),
    ),
    Layer.provide(NodeServices.layer),
  ),
);

function runGit(args: ReadonlyArray<string>) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

// Real git with `url.insteadOf` in a global config of its own, so no clone leaves the machine.
function provisionWithRewrittenOrigin(input: {
  readonly existingOrigin: string | null;
  readonly rewrittenTo: "mirror" | "https://github.com/openai/other.git";
}) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
      const home = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-git-" });
      const mirror = path.join(home, "openai", "codex.git");
      runGit(["init", "--quiet", "--bare", mirror]);
      const target = input.rewrittenTo === "mirror" ? mirror : input.rewrittenTo;
      const globalConfig = path.join(home, "gitconfig");
      // The whole URL, to outrank any `https://github.com/` rewrite the machine already has.
      runGit([
        "config",
        "--file",
        globalConfig,
        `url.${target}.insteadOf`,
        "https://github.com/openai/codex.git",
      ]);
      vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
      if (input.existingOrigin) {
        const checkout = path.join(parent, "codex");
        runGit(["init", "--quiet", checkout]);
        runGit(["-C", checkout, "remote", "add", "origin", input.existingOrigin]);
      }
      const provisioner = yield* makeGitHubProjectProvisioner({
        homeDir: parent,
        fileSystem,
        path,
        git: yield* GitCore,
        github: unavailableGitHubCli(),
      });
      return yield* provisioner
        .provisionCheckout(makeInput(parent), { publish: () => Effect.void })
        .pipe(
          Effect.map((result) => result.checkout),
          Effect.catch((error) => Effect.succeed(error.code)),
        );
    }).pipe(Effect.scoped, Effect.provide(GitCoreTestLayer)),
  );
}

describe("GitHub project provisioning", () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    {
      name: "reuses a clone whose origin is rewritten to a mirror",
      existingOrigin: "https://github.com/openai/codex.git",
      rewrittenTo: "mirror" as const,
      expected: "reused",
    },
    {
      name: "accepts a new clone fetched through a mirror",
      existingOrigin: null,
      rewrittenTo: "mirror" as const,
      expected: "created",
    },
    {
      name: "refuses a clone of another repository behind the same git setting",
      existingOrigin: "https://github.com/openai/other.git",
      rewrittenTo: "mirror" as const,
      expected: "DESTINATION_CONFLICT",
    },
    {
      name: "refuses an origin that insteadOf redirects to another GitHub repository",
      existingOrigin: "https://github.com/openai/codex.git",
      rewrittenTo: "https://github.com/openai/other.git" as const,
      expected: "DESTINATION_CONFLICT",
    },
  ])("$name", async ({ expected, ...input }) => {
    await expect(provisionWithRewrittenOrigin(input)).resolves.toBe(expected);
  });

  it("uses authenticated GitHub CLI cloning without forcing SSH or HTTPS", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        const ghCalls: ReadonlyArray<string>[] = [];
        const github = {
          getViewerLogin: () => Effect.succeed("octocat"),
          execute: (input: Parameters<GitHubCliShape["execute"]>[0]) =>
            Effect.gen(function* () {
              ghCalls.push(input.args);
              yield* fileSystem.makeDirectory(input.args[4] ?? "", { recursive: true });
              return {
                code: 0,
                stdout: "",
                stderr: "",
                signal: null,
                timedOut: false,
              };
            }),
        } as unknown as GitHubCliShape;
        const git = {
          execute: () =>
            Effect.succeed({
              code: 0,
              stdout: "https://github.com/openai/codex.git\n",
              stderr: "",
            }),
        } as unknown as GitCoreShape;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem,
          path,
          git,
          github,
        });
        return {
          provisioned: yield* provisioner.provisionCheckout(makeInput(parent), {
            publish: () => Effect.void,
          }),
          ghCalls,
        };
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(result.provisioned.checkout).toBe("created");
    expect(result.ghCalls).toEqual([
      [
        "repo",
        "clone",
        "--no-upstream",
        "openai/codex",
        expect.stringContaining(".synara-clone-"),
        "--",
        "--progress",
      ],
    ]);
  });

  it("clones into staging, verifies origin, and atomically promotes the checkout", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        const calls: string[] = [];
        const git = {
          execute: (input: Parameters<GitCoreShape["execute"]>[0]) =>
            Effect.gen(function* () {
              calls.push(input.operation);
              if (input.operation === "clone public GitHub project") {
                yield* fileSystem.makeDirectory(input.args.at(-1) ?? "", { recursive: true });
                return { code: 0, stdout: "", stderr: "" };
              }
              return {
                code: 0,
                stdout: "https://github.com/openai/codex.git\n",
                stderr: "",
              };
            }),
        } as unknown as GitCoreShape;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem,
          path,
          git,
          github: unavailableGitHubCli(),
        });
        const provisioned = yield* provisioner.provisionCheckout(makeInput(parent), {
          publish: () => Effect.void,
        });
        return {
          provisioned,
          calls,
          entries: yield* fileSystem.readDirectory(parent),
        };
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(result.provisioned.checkout).toBe("created");
    expect(result.provisioned.workspaceRoot).toMatch(/[/\\]codex$/);
    expect(result.entries).toEqual(["codex"]);
    expect(result.calls).toEqual(["clone public GitHub project", "verify GitHub project clone"]);
  });

  it("reuses an existing checkout with the same GitHub origin", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        yield* fileSystem.makeDirectory(path.join(parent, "codex"));
        const calls: string[] = [];
        const git = {
          execute: (input: Parameters<GitCoreShape["execute"]>[0]) =>
            Effect.sync(() => {
              calls.push(input.operation);
              return { code: 0, stdout: "git@github.com:openai/codex.git\n", stderr: "" };
            }),
        } as unknown as GitCoreShape;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem,
          path,
          git,
          github: unavailableGitHubCli(),
        });
        return {
          provisioned: yield* provisioner.provisionCheckout(makeInput(parent), {
            publish: () => Effect.void,
          }),
          calls,
        };
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(result.provisioned.checkout).toBe("reused");
    expect(result.calls).toEqual(["verify GitHub project clone"]);
  });

  it("reports a conflict for an existing directory that is not a Git checkout", async () => {
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        yield* fileSystem.makeDirectory(path.join(parent, "codex"));
        const git = {
          execute: () =>
            Effect.succeed({
              code: 128,
              stdout: "",
              stderr: "fatal: not a git repository",
            }),
        } as unknown as GitCoreShape;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem,
          path,
          git,
          github: unavailableGitHubCli(),
        });
        return yield* provisioner
          .provisionCheckout(makeInput(parent), { publish: () => Effect.void })
          .pipe(Effect.flip);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(failure.code).toBe("DESTINATION_CONFLICT");
    expect(failure.retryable).toBe(false);
  });

  it("inspects an existing destination with Git's messages in English", async () => {
    // A Git that translates its messages unless it is run with the C locale.
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        yield* fileSystem.makeDirectory(path.join(parent, "codex"));
        const git = {
          execute: (input: Parameters<GitCoreShape["execute"]>[0]) =>
            Effect.succeed({
              code: 128,
              stdout: "",
              stderr:
                input.env?.LC_ALL === "C"
                  ? "fatal: not a git repository (or any of the parent directories): .git"
                  : "fatal: kein Git-Repository (oder irgendein Elternverzeichnis): .git",
            }),
        } as unknown as GitCoreShape;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem,
          path,
          git,
          github: unavailableGitHubCli(),
        });
        return yield* provisioner
          .provisionCheckout(makeInput(parent), { publish: () => Effect.void })
          .pipe(Effect.flip);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(failure.code).toBe("DESTINATION_CONFLICT");
  });

  it("preserves transient Git failures while inspecting an existing checkout", async () => {
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        yield* fileSystem.makeDirectory(path.join(parent, "codex"));
        const git = {
          execute: () =>
            Effect.fail(
              new GitCommandError({
                operation: "verify GitHub project clone",
                command: "git remote get-url origin",
                cwd: path.join(parent, "codex"),
                detail: "connection reset",
              }),
            ),
        } as unknown as GitCoreShape;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem,
          path,
          git,
          github: unavailableGitHubCli(),
        });
        return yield* provisioner
          .provisionCheckout(makeInput(parent), { publish: () => Effect.void })
          .pipe(Effect.flip);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(failure.code).toBe("NETWORK_ERROR");
    expect(failure.retryable).toBe(true);
  });

  it("removes only its owned staging directory after a failed clone", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        const git = {
          execute: (input: Parameters<GitCoreShape["execute"]>[0]) =>
            Effect.gen(function* () {
              const stagingPath = input.args.at(-1) ?? "";
              yield* fileSystem.makeDirectory(stagingPath, { recursive: true });
              return yield* new GitCommandError({
                operation: input.operation,
                command: "git clone",
                cwd: input.cwd,
                detail: "connection reset",
              });
            }),
        } as unknown as GitCoreShape;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem,
          path,
          git,
          github: unavailableGitHubCli(),
        });
        const failure = yield* provisioner
          .provisionCheckout(makeInput(parent), { publish: () => Effect.void })
          .pipe(Effect.flip);
        return { failure, entries: yield* fileSystem.readDirectory(parent) };
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(result.failure).toBeInstanceOf(GitHubProjectProvisioningError);
    expect(result.failure.code).toBe("NETWORK_ERROR");
    expect(result.entries).toEqual([]);
  });

  it("classifies Git HTTPS 403 responses as an authentication problem", async () => {
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        const git = {
          execute: (input: Parameters<GitCoreShape["execute"]>[0]) =>
            Effect.fail(
              new GitCommandError({
                operation: input.operation,
                command: "git clone",
                cwd: input.cwd,
                detail: "fatal: unable to access repository: The requested URL returned error: 403",
              }),
            ),
        } as unknown as GitCoreShape;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem,
          path,
          git,
          github: unavailableGitHubCli(),
        });
        return yield* provisioner
          .provisionCheckout(makeInput(parent), { publish: () => Effect.void })
          .pipe(Effect.flip);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(failure.code).toBe("AUTH_REQUIRED");
    expect(failure.retryable).toBe(false);
  });

  it("distinguishes the configured clone timeout from a network timeout", async () => {
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        const git = {
          execute: (input: Parameters<GitCoreShape["execute"]>[0]) =>
            Effect.fail(
              new GitCommandError({
                operation: input.operation,
                command: "git clone",
                cwd: input.cwd,
                detail: "git clone timed out.",
              }),
            ),
        } as unknown as GitCoreShape;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem,
          path,
          git,
          github: unavailableGitHubCli(),
        });
        return yield* provisioner
          .provisionCheckout(makeInput(parent), { publish: () => Effect.void })
          .pipe(Effect.flip);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(failure.code).toBe("CLONE_TIMEOUT");
    expect(failure.retryable).toBe(false);
    expect(failure.message).toContain("30-minute limit");
  });

  it("reports a destination conflict when the target appears during promotion", async () => {
    const failure = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        const git = {
          execute: (input: Parameters<GitCoreShape["execute"]>[0]) =>
            Effect.gen(function* () {
              if (input.operation === "clone public GitHub project") {
                yield* fileSystem.makeDirectory(input.args.at(-1) ?? "", { recursive: true });
                return { code: 0, stdout: "", stderr: "" };
              }
              return {
                code: 0,
                stdout: "https://github.com/openai/codex.git\n",
                stderr: "",
              };
            }),
        } as unknown as GitCoreShape;
        const fileSystemWithPromotionRace = {
          ...fileSystem,
          rename: () =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "AlreadyExists",
                module: "FileSystem",
                method: "rename",
              }),
            ),
        } satisfies FileSystem.FileSystem;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem: fileSystemWithPromotionRace,
          path,
          git,
          github: unavailableGitHubCli(),
        });
        return yield* provisioner
          .provisionCheckout(makeInput(parent), { publish: () => Effect.void })
          .pipe(Effect.flip);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(failure.code).toBe("DESTINATION_CONFLICT");
    expect(failure.retryable).toBe(false);
  });

  it("removes its staging directory when an in-flight clone is cancelled", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "synara-provision-" });
        const cloneStarted = yield* Deferred.make<void>();
        const git = {
          execute: (input: Parameters<GitCoreShape["execute"]>[0]) =>
            Effect.gen(function* () {
              const stagingPath = input.args.at(-1) ?? "";
              yield* fileSystem.makeDirectory(stagingPath, { recursive: true });
              yield* Deferred.succeed(cloneStarted, undefined);
              return yield* Effect.never;
            }),
        } as unknown as GitCoreShape;
        const provisioner = yield* makeGitHubProjectProvisioner({
          homeDir: parent,
          fileSystem,
          path,
          git,
          github: unavailableGitHubCli(),
        });
        const fiber = yield* provisioner
          .provisionCheckout(makeInput(parent), {
            publish: () => Effect.void,
          })
          .pipe(Effect.forkScoped);

        yield* Deferred.await(cloneStarted);
        yield* Fiber.interrupt(fiber);
        return yield* fileSystem.readDirectory(parent);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    expect(result).toEqual([]);
  });
});
