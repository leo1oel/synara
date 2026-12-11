import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  claudeProjectDirectoryName,
  discoverClaudeFolderSessions,
  discoverCodexFolderSessions,
} from "./folderSessionDiscovery";

let root: string;
let folder: string;
// Encodes to the same Claude directory name as `folder`: "…/paper-a" vs "…/paper/a".
let lookalike: string;
let other: string;

const jsonl = (rows: ReadonlyArray<unknown>) => rows.map((row) => JSON.stringify(row)).join("\n");
const sameFolder = async (cwd: string) => (await realpath(cwd).catch(() => cwd)) === folder;

async function writeAt(file: string, content: string, minutesAgo: number) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  const when = new Date(Date.now() - minutesAgo * 60_000);
  await utimes(file, when, when);
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "synara-folder-sessions-")));
  folder = path.join(root, "work", "paper-a");
  lookalike = path.join(root, "work", "paper", "a");
  other = path.join(root, "work", "thesis");
  for (const dir of [folder, lookalike, other]) await mkdir(dir, { recursive: true });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("discoverClaudeFolderSessions", () => {
  const claudeSession = (cwd: string, prompt: string, extra: ReadonlyArray<unknown> = []) =>
    jsonl([
      {
        type: "user",
        cwd,
        isSidechain: false,
        entrypoint: "claude-vscode",
        message: { role: "user", content: prompt },
      },
      {
        type: "assistant",
        cwd,
        isSidechain: false,
        message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
      },
      ...extra,
    ]);

  it("lists only sessions recorded for the folder, newest first, titled by rename or first prompt", async () => {
    const configDir = path.join(root, "home", ".claude");
    const projectDir = path.join(configDir, "projects", claudeProjectDirectoryName(folder));
    expect(claudeProjectDirectoryName(lookalike)).toBe(claudeProjectDirectoryName(folder));
    const vscode = randomUUID();
    const terminal = randomUUID();
    const renamed = randomUUID();
    const collision = randomUUID();
    const empty = randomUUID();
    await writeAt(
      path.join(projectDir, `${vscode}.jsonl`),
      claudeSession(folder, "Tighten the abstract"),
      30,
    );
    await writeAt(
      path.join(projectDir, `${terminal}.jsonl`),
      claudeSession(folder, "Fix the bibliography"),
      5,
    );
    await writeAt(
      path.join(projectDir, `${renamed}.jsonl`),
      claudeSession(folder, "first prompt", [
        { type: "custom-title", customTitle: "Related work pass" },
      ]),
      10,
    );
    // Same directory name, different folder: never listed.
    await writeAt(
      path.join(projectDir, `${collision}.jsonl`),
      claudeSession(lookalike, "Not this folder"),
      1,
    );
    // No real prompt: nothing to continue.
    await writeAt(
      path.join(projectDir, `${empty}.jsonl`),
      jsonl([
        {
          type: "user",
          cwd: folder,
          isMeta: true,
          message: { role: "user", content: "<command-name>/clear</command-name>" },
        },
      ]),
      2,
    );
    // Another project's directory, and a subagent transcript below a session: never read.
    await writeAt(
      path.join(configDir, "projects", claudeProjectDirectoryName(other), `${randomUUID()}.jsonl`),
      claudeSession(other, "Thesis chapter"),
      1,
    );
    await writeAt(
      path.join(projectDir, vscode, "subagents", `${randomUUID()}.jsonl`),
      claudeSession(folder, "sub"),
      1,
    );

    const sessions = await discoverClaudeFolderSessions({
      configDir,
      folders: [folder],
      sameFolder,
      limit: 10,
    });
    expect(sessions.map((session) => [session.externalId, session.title])).toEqual([
      [terminal, "Fix the bibliography"],
      [renamed, "Related work pass"],
      [vscode, "Tighten the abstract"],
    ]);
    expect(
      sessions.every((session) => session.provider === "claudeAgent" && session.cwd === folder),
    ).toBe(true);
  });

  it("takes the typed prompt after VS Code's IDE context in the same message", async () => {
    const configDir = path.join(root, "home", ".claude");
    const projectDir = path.join(configDir, "projects", claudeProjectDirectoryName(folder));
    const id = randomUUID();
    await writeAt(
      path.join(projectDir, `${id}.jsonl`),
      jsonl([
        {
          type: "user",
          cwd: folder,
          isSidechain: false,
          entrypoint: "claude-vscode",
          message: {
            role: "user",
            content: [
              { type: "text", text: "<ide_opened_file>The user opened main.tex</ide_opened_file>" },
              { type: "text", text: "Shorten the conclusion" },
            ],
          },
        },
      ]),
      1,
    );
    const sessions = await discoverClaudeFolderSessions({
      configDir,
      folders: [folder],
      sameFolder,
      limit: 10,
    });
    expect(sessions.map((session) => [session.externalId, session.title])).toEqual([
      [id, "Shorten the conclusion"],
    ]);
  });

  it("honours the limit and finds nothing when the folder has no Claude directory", async () => {
    const configDir = path.join(root, "home", ".claude");
    const projectDir = path.join(configDir, "projects", claudeProjectDirectoryName(folder));
    for (let i = 0; i < 4; i += 1) {
      await writeAt(
        path.join(projectDir, `${randomUUID()}.jsonl`),
        claudeSession(folder, `Prompt ${i}`),
        i,
      );
    }
    expect(
      await discoverClaudeFolderSessions({ configDir, folders: [folder], sameFolder, limit: 2 }),
    ).toHaveLength(2);
    expect(
      await discoverClaudeFolderSessions({
        configDir,
        folders: [other],
        sameFolder: async (cwd) => cwd === other,
        limit: 10,
      }),
    ).toEqual([]);
  });
});

describe("discoverCodexFolderSessions", () => {
  const rollout = (input: {
    id: string;
    cwd: string;
    prompt?: string;
    source?: unknown;
    instructions?: string;
  }) =>
    jsonl([
      {
        timestamp: "2026-11-01T10:00:00.000Z",
        type: "session_meta",
        payload: {
          id: input.id,
          timestamp: "2026-11-01T10:00:00.000Z",
          cwd: input.cwd,
          originator: "codex_vscode",
          source: input.source ?? "vscode",
          ...(input.instructions ? { instructions: input.instructions } : {}),
        },
      },
      ...(input.prompt
        ? [
            {
              type: "response_item",
              payload: {
                type: "message",
                role: "user",
                content: [
                  { type: "input_text", text: "<environment_context>…</environment_context>" },
                ],
              },
            },
            { type: "event_msg", payload: { type: "user_message", message: input.prompt } },
          ]
        : []),
    ]);
  const file = (home: string, day: string, id: string) =>
    path.join(
      home,
      "sessions",
      ...day.split("/"),
      `rollout-${day.replaceAll("/", "-")}T10-00-00-${id}.jsonl`,
    );

  it("lists only the folder's rollouts, skipping subagents and empty sessions, titled by thread name", async () => {
    const codexHome = path.join(root, "home", ".codex");
    const named = randomUUID();
    const plain = randomUUID();
    const long = randomUUID();
    const subagent = randomUUID();
    const empty = randomUUID();
    const elsewhere = randomUUID();
    await writeAt(
      file(codexHome, "2026/10/30", named),
      rollout({ id: named, cwd: folder, prompt: "Draft the intro" }),
      60,
    );
    await writeAt(
      file(codexHome, "2026/11/01", plain),
      rollout({ id: plain, cwd: folder, prompt: "Check the proofs" }),
      3,
    );
    // Base instructions push the first record past the head read.
    await writeAt(
      file(codexHome, "2026/11/01", long),
      rollout({ id: long, cwd: folder, prompt: "Long head", instructions: "x".repeat(400 * 1024) }),
      20,
    );
    await writeAt(
      file(codexHome, "2026/11/01", subagent),
      rollout({ id: subagent, cwd: folder, prompt: "sub", source: { subagent: "review" } }),
      1,
    );
    await writeAt(file(codexHome, "2026/11/01", empty), rollout({ id: empty, cwd: folder }), 1);
    await writeAt(
      file(codexHome, "2026/11/01", elsewhere),
      rollout({ id: elsewhere, cwd: other, prompt: "Thesis" }),
      1,
    );
    await writeAt(
      path.join(codexHome, "session_index.jsonl"),
      jsonl([
        { id: named, thread_name: "Old name", updated_at: "2026-10-30T10:00:00Z" },
        { id: named, thread_name: "Introduction rewrite", updated_at: "2026-10-31T10:00:00Z" },
        { id: elsewhere, thread_name: "Thesis", updated_at: "2026-11-01T10:00:00Z" },
      ]),
      1,
    );

    const sessions = await discoverCodexFolderSessions({
      codexHome,
      folders: [folder],
      sameFolder,
      limit: 10,
    });
    // The long-head session is found by its id and cwd; its prompt is past the head read.
    expect(sessions.map((session) => [session.externalId, session.title])).toEqual([
      [plain, "Check the proofs"],
      [long, ""],
      [named, "Introduction rewrite"],
    ]);
    expect(
      sessions.every((session) => session.provider === "codex" && session.cwd === folder),
    ).toBe(true);
  });

  it("falls back to the rollout's input_text user message when no user_message event exists", async () => {
    const codexHome = path.join(root, "home", ".codex");
    const id = randomUUID();
    await writeAt(
      file(codexHome, "2026/11/02", id),
      jsonl([
        {
          type: "session_meta",
          payload: { id, cwd: folder, originator: "codex_vscode", source: "vscode" },
        },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [
              { type: "input_text", text: "<environment_context>…</environment_context>" },
              { type: "input_text", text: "Rename the lemma labels" },
            ],
          },
        },
      ]),
      1,
    );
    const sessions = await discoverCodexFolderSessions({
      codexHome,
      folders: [folder],
      sameFolder,
      limit: 10,
    });
    expect(sessions.map((session) => [session.externalId, session.title])).toEqual([
      [id, "Rename the lemma labels"],
    ]);
  });

  // Bug fixed here: an opened session started on Codex's static default, which a ChatGPT
  // sign-in refuses, so the chat continues on the session's own model instead. Records
  // follow the rollouts Codex CLI 0.169 wrote for one answered and one refused turn.
  describe("the model a session continues on", () => {
    const meta = (id: string) => ({
      timestamp: "2026-12-11T10:07:59.877Z",
      type: "session_meta",
      payload: { id, cwd: folder, originator: "codex_exec", source: "exec" },
    });
    const turnContext = (model: string) => ({
      timestamp: "2026-12-11T10:07:59.891Z",
      type: "turn_context",
      payload: {
        turn_id: randomUUID(),
        cwd: folder,
        approval_policy: "never",
        model,
        collaboration_mode: {
          mode: "default",
          settings: { model, reasoning_effort: null, developer_instructions: null },
        },
        summary: "none",
        sandbox_policy: { type: "read-only" },
      },
    });
    const userMessage = (prompt: string) => ({
      type: "event_msg",
      payload: { type: "user_message", message: prompt },
    });
    const toolCall = (output: string) => [
      {
        type: "response_item",
        payload: {
          type: "function_call",
          name: "exec_command",
          arguments: '{"cmd":"cat proofs.tex"}',
          call_id: "call_1",
        },
      },
      {
        type: "response_item",
        payload: { type: "function_call_output", call_id: "call_1", output },
      },
    ];
    const answered = (model: string, prompt: string, extra: ReadonlyArray<unknown> = []) => [
      turnContext(model),
      userMessage(prompt),
      ...extra,
      {
        type: "response_item",
        payload: {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "Done." }],
        },
      },
      { type: "event_msg", payload: { type: "task_complete", last_agent_message: "Done." } },
    ];
    const refused = (model: string, prompt: string) => [
      turnContext(model),
      userMessage(prompt),
      {
        type: "event_msg",
        payload: {
          type: "task_complete",
          last_agent_message: null,
          error: {
            message: `{"error":{"type":"invalid_request_error","code":"unsupported_model","message":"The '${model}' model is not supported when using Codex with a ChatGPT account."}}`,
            codex_error_info: "other",
          },
        },
      },
    ];
    const discover = async (codexHome: string) =>
      (
        await discoverCodexFolderSessions({ codexHome, folders: [folder], sameFolder, limit: 10 })
      ).map((session) => [session.externalId, session.model]);

    it("is the model of the latest turn the account answered, never a refused turn's", async () => {
      const codexHome = path.join(root, "home", ".codex");
      const switched = randomUUID();
      const refusedLast = randomUUID();
      const neverAnswered = randomUUID();
      const unrecorded = randomUUID();
      await writeAt(
        file(codexHome, "2026/12/11", switched),
        jsonl([
          meta(switched),
          ...answered("gpt-6-luna", "Remember OTTER-7356"),
          ...answered("gpt-5.6-luna", "Say hello"),
        ]),
        4,
      );
      await writeAt(
        file(codexHome, "2026/12/11", refusedLast),
        jsonl([
          meta(refusedLast),
          ...answered("gpt-6-luna", "Remember OTTER-7356"),
          ...refused("gpt-6-astra", "What is the code word?"),
        ]),
        3,
      );
      await writeAt(
        file(codexHome, "2026/12/11", neverAnswered),
        jsonl([meta(neverAnswered), ...refused("gpt-6-astra", "Say hello")]),
        2,
      );
      await writeAt(
        file(codexHome, "2026/12/11", unrecorded),
        jsonl([meta(unrecorded), userMessage("No turn record")]),
        1,
      );

      expect(await discover(codexHome)).toEqual([
        [unrecorded, undefined],
        [neverAnswered, undefined],
        [refusedLast, "gpt-6-luna"],
        [switched, "gpt-5.6-luna"],
      ]);
    });

    it("reads the latest turns past the head read from the session's tail", async () => {
      const codexHome = path.join(root, "home", ".codex");
      const bigOutput = "y".repeat(300 * 1024);
      const switchedLate = randomUUID();
      const refusedLate = randomUUID();
      // The first turn's tool output pushes every later turn past the head read.
      await writeAt(
        file(codexHome, "2026/12/11", switchedLate),
        jsonl([
          meta(switchedLate),
          ...answered("gpt-6-luna", "Summarize the proofs", toolCall(bigOutput)),
          ...answered("gpt-5.6-luna", "Shorter, please"),
        ]),
        2,
      );
      await writeAt(
        file(codexHome, "2026/12/11", refusedLate),
        jsonl([
          meta(refusedLate),
          ...answered("gpt-6-luna", "Summarize the proofs", toolCall(bigOutput)),
          ...refused("gpt-6-astra", "Shorter, please"),
        ]),
        1,
      );

      expect(await discover(codexHome)).toEqual([
        [refusedLate, "gpt-6-luna"],
        [switchedLate, "gpt-5.6-luna"],
      ]);
    });
  });

  it("finds nothing without a sessions directory", async () => {
    expect(
      await discoverCodexFolderSessions({
        codexHome: path.join(root, "missing"),
        folders: [folder],
        sameFolder,
        limit: 10,
      }),
    ).toEqual([]);
  });
});
