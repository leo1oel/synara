import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";
import { afterEach, expect, vi } from "vitest";

import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { TextGeneration } from "../Services/TextGeneration.ts";
import { CodexTextGenerationLive, codexTextHomesDirectory } from "./CodexTextGeneration.ts";

const TestLayer = CodexTextGenerationLive.pipe(
  Layer.provideMerge(ServerSettingsService.layerTest()),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "synara-codex-resident-" })),
  Layer.provideMerge(NodeServices.layer),
);

/** A `codex` that logs each start and answers with the number of the request it got. */
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const log = (line) => fs.appendFileSync(process.env.LOG_PATH || LOG, line + "\\n");
if (args[0] === "--version") {
  if (MODE === "refusing-late" && fs.existsSync(LOG + ".refused")) {
    fs.writeFileSync(require("node:path").join(HOME, "auth.json"), '{"OPENAI_API_KEY":"fixture-b"}');
    log("switched");
  }
  console.log("codex-cli 0.180.0");
} else if (args[0] === "exec") {
  log("exec");
  fs.writeFileSync(args[args.indexOf("--output-last-message") + 1], JSON.stringify({ text: "once" }));
} else if (MODE === "broken") {
  process.exit(1);
} else {
  log("app-server " + process.pid);
  const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
  let threads = 0;
  let turns = 0;
  let held;
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === "thread/start") {
      if (MODE.endsWith("switching")) {
        fs.writeFileSync(require("node:path").join(HOME, "auth.json"), '{"OPENAI_API_KEY":"fixture-b"}');
        log("switched");
      }
      if (MODE === "refusing-late") fs.writeFileSync(LOG + ".refused", "");
      if (MODE.startsWith("refusing")) return say({ id, error: { code: -32600, message: "no" } });
      const threadId = "t" + ++threads;
      if (fs.existsSync(require("node:path").join(process.env.CODEX_HOME, "auth.json"))) log("auth-on-disk");
      say({ id, result: { thread: { id: threadId } } });
    } else if (method === "turn/start") {
      log("sent");
      const text = params.input[0].text;
      say({ id, result: { turn: { id: "u" } } });
      if (text.includes("DIE")) process.exit(1);
      const threadId = params.threadId;
      const word = text.match(/WORD-[a-z]+/)[0];
      const answer = () => {
        say({ method: "item/completed", params: { threadId, turnId: "u", item: { type: "agentMessage", text: threadId + " " + word } } });
        say({ method: "turn/completed", params: { threadId, turn: { id: "u", status: "completed" } } });
      };
      turns += 1;
      // Held until another turn arrives, so one request after another could never finish.
      if (text.includes("WORD-slow") && turns === 1) held = answer;
      else {
        answer();
        held?.();
        held = undefined;
      }
    } else if (method === "thread/loaded/list") {
      say({ id, result: { data: [] } });
    } else {
      say({ id, result: {} });
    }
  });
}
`;

const withFakeCodex = <A, E, R>(
  mode:
    | "serving"
    | "broken"
    | "refusing"
    | "switching"
    | "refusing-switching"
    | "refusing-late"
    | "hanging",
  body: (readLog: Effect.Effect<ReadonlyArray<string>>) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "synara-fake-codex-" });
    const logPath = path.join(root, "log");
    const binary = path.join(root, "codex");
    yield* fs.writeFileString(
      binary,
      FAKE_CODEX.replace(
        'const fs = require("node:fs");',
        `const fs = require("node:fs");\nconst MODE = ${JSON.stringify(mode)};\nconst LOG = ${JSON.stringify(logPath)};\nconst HOME = ${JSON.stringify(path.join(root, "home"))};`,
      ),
    );
    yield* fs.chmod(binary, 0o755);
    yield* fs.writeFileString(logPath, "");
    vi.stubEnv("PATH", `${root}:${process.env.PATH ?? ""}`);
    vi.stubEnv("SYNARA_HOME", root);
    vi.stubEnv("CODEX_HOME", path.join(root, "home"));
    yield* fs.makeDirectory(path.join(root, "home"));
    yield* fs.writeFileString(path.join(root, "home", "auth.json"), auth("a"));
    return yield* body(
      fs.readFileString(logPath).pipe(
        Effect.map((log) => log.split("\n").filter(Boolean)),
        Effect.orDie,
      ),
    );
  });

const synonyms = (word: string) =>
  Effect.gen(function* () {
    const textGeneration = yield* TextGeneration;
    const { text } = yield* textGeneration.generateTextTask({
      cwd: process.cwd(),
      prompt: word,
      purpose: "synonyms",
      modelSelection: { provider: "codex", instanceId: "codex", model: "gpt-6-luna" },
    });
    return text;
  });

const auth = (account: string) => JSON.stringify({ OPENAI_API_KEY: `fixture-${account}` });

const startedPids = (log: ReadonlyArray<string>) =>
  log.filter((line) => line.startsWith("app-server ")).map((line) => Number(line.split(" ")[1]));

const ended = (pid: number) =>
  Effect.promise(() => vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow()));

afterEach(() => {
  vi.unstubAllEnvs();
});

// The fake binary is a POSIX script, and auxiliary Codex generation is unavailable on Windows.
// Process teardown waits on real time.
it.layer(TestLayer, { excludeTestServices: true })("resident Codex synonyms", (it) => {
  it.effect.skipIf(process.platform === "win32")(
    "serves requests at once from one process, each on its own thread, and replaces a dead one",
    () =>
      withFakeCodex("serving", (readLog) =>
        Effect.gen(function* () {
          const answers = yield* Effect.all([synonyms("WORD-slow"), synonyms("WORD-fast")], {
            concurrency: "unbounded",
          });
          expect(answers.map((answer) => answer.split(" ")[1])).toEqual(["WORD-slow", "WORD-fast"]);
          expect(new Set(answers.map((answer) => answer.split(" ")[0])).size).toBe(2);
          expect(startedPids(yield* readLog)).toHaveLength(1);

          // The process dies holding the sentence: the writer is told, nothing is sent twice.
          const lost = yield* synonyms("WORD-x DIE").pipe(Effect.flip);
          expect(lost.message).toContain("Try again.");
          expect(yield* synonyms("WORD-after")).toContain("WORD-after");
          const log = yield* readLog;
          expect(log.filter((line) => line.startsWith("app-server"))).toHaveLength(2);
          expect(log).not.toContain("exec");
        }),
      ),
  );

  it.effect.skipIf(process.platform === "win32")(
    "replaces the process when the login or the settings change, keeping no login file",
    () =>
      withFakeCodex("serving", (readLog) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const settings = yield* ServerSettingsService;
          yield* synonyms("WORD-a");
          yield* fs.writeFileString(path.join(process.env.CODEX_HOME!, "auth.json"), auth("b"));
          yield* synonyms("WORD-b");
          const [first, second] = startedPids(yield* readLog);
          expect(second).toBeDefined();
          yield* ended(first!);

          yield* settings.updateSettings({
            synonymsModelSelection: { provider: "codex", model: "gpt-6-luna" },
          });
          yield* ended(second!);
          yield* synonyms("WORD-c");
          const log = yield* readLog;
          expect(startedPids(log)).toHaveLength(3);
          expect(log).not.toContain("auth-on-disk");
        }),
      ),
  );

  it.effect("removes the login copies a dead server left, and no one else's", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "synara-sweep-" });
      const { stateDir } = yield* ServerConfig;
      vi.stubEnv("TMPDIR", temp);
      const homes = codexTextHomesDirectory(temp, stateDir);
      // Beyond any real process id.
      const dead = path.join(homes, "2000000000-a");
      const kept = [
        path.join(homes, `${process.pid}-a`),
        path.join(homes, "notes"),
        path.join(temp, "synara-codex-text-home-2000000000-a"),
        path.join(codexTextHomesDirectory(temp, "another data home"), "2000000000-a"),
      ];
      for (const home of [dead, ...kept]) yield* fs.makeDirectory(home, { recursive: true });
      yield* fs.chmod(homes, 0o700);
      yield* fs.writeFileString(path.join(dead, "auth.json"), auth("left"));
      const file = path.join(homes, "2000000000-file");
      yield* fs.writeFileString(file, "not a home");
      yield* Layer.build(Layer.fresh(CodexTextGenerationLive)).pipe(Effect.scoped);
      expect(yield* fs.exists(dead)).toBe(false);
      for (const left of [...kept, file]) expect(yield* fs.exists(left)).toBe(true);
    }),
  );

  for (const mode of ["switching", "refusing-switching", "refusing-late"] as const) {
    it.effect.skipIf(process.platform === "win32")(
      `sends nothing when the login changes while a thread opens (${mode})`,
      () =>
        withFakeCodex(mode, (readLog) =>
          Effect.gen(function* () {
            const failed = yield* synonyms("WORD-a").pipe(Effect.flip);
            expect(failed.message).toContain("login changed");
            const log = yield* readLog;
            expect(log).toContain("switched");
            expect(log).not.toContain("sent");
            expect(log).not.toContain("exec");
          }),
        ),
    );
  }

  for (const [mode, why] of [
    ["broken", "the app-server cannot start"],
    ["refusing", "the app-server opens no thread"],
  ] as const) {
    it.effect.skipIf(process.platform === "win32")(`runs once per request when ${why}`, () =>
      withFakeCodex(mode, (readLog) =>
        Effect.gen(function* () {
          expect(yield* synonyms("WORD-a")).toBe("once");
          expect((yield* readLog).filter((line) => line === "exec")).toHaveLength(1);
        }),
      ),
    );
  }
});
