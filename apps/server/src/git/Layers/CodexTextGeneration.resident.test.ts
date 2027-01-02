import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Path } from "effect";
import { afterEach, expect, vi } from "vitest";

import { ServerConfig } from "../../config.ts";
import { TextGeneration } from "../Services/TextGeneration.ts";
import { CodexTextGenerationLive } from "./CodexTextGeneration.ts";

const TestLayer = CodexTextGenerationLive.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "synara-codex-resident-" })),
  Layer.provideMerge(NodeServices.layer),
);

/** A `codex` that logs each start and answers with the number of the request it got. */
const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const log = (line) => fs.appendFileSync(process.env.LOG_PATH || LOG, line + "\\n");
if (args[0] === "--version") {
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
  require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === "thread/start") {
      const threadId = "t" + ++threads;
      say({ id, result: { thread: { id: threadId } } });
    } else if (method === "turn/start") {
      const text = params.input[0].text;
      say({ id, result: { turn: { id: "u" } } });
      if (text.includes("DIE")) process.exit(1);
      const threadId = params.threadId;
      const word = text.match(/WORD-[a-z]+/)[0];
      setTimeout(() => {
        say({ method: "item/completed", params: { threadId, item: { type: "agentMessage", text: threadId + " " + word } } });
        say({ method: "turn/completed", params: { threadId, turn: { status: "completed" } } });
      }, text.includes("WORD-slow") ? 200 : 0);
    } else {
      say({ id, result: {} });
    }
  });
}
`;

const withFakeCodex = <A, E, R>(
  mode: "serving" | "broken",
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
        `const fs = require("node:fs");\nconst MODE = ${JSON.stringify(mode)};\nconst LOG = ${JSON.stringify(logPath)};`,
      ),
    );
    yield* fs.chmod(binary, 0o755);
    yield* fs.writeFileString(logPath, "");
    vi.stubEnv("PATH", `${root}:${process.env.PATH ?? ""}`);
    vi.stubEnv("SYNARA_HOME", root);
    vi.stubEnv("CODEX_HOME", path.join(root, "home"));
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
          expect(yield* readLog).toHaveLength(1);

          // The process dies mid-request: the answer comes from a one-shot run.
          expect(yield* synonyms("WORD-x DIE")).toBe("once");
          expect(yield* synonyms("WORD-after")).toContain("WORD-after");
          const log = yield* readLog;
          expect(log.filter((line) => line.startsWith("app-server"))).toHaveLength(2);
          expect(log.filter((line) => line === "exec")).toHaveLength(1);
        }),
      ),
  );

  it.effect.skipIf(process.platform === "win32")(
    "runs once per request when the app-server cannot start",
    () =>
      withFakeCodex("broken", (readLog) =>
        Effect.gen(function* () {
          expect(yield* synonyms("WORD-a")).toBe("once");
          expect(yield* readLog).toEqual(["exec"]);
        }),
      ),
  );
});
