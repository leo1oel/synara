import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./158_Swarms.ts";

const insertSwarm = (sql: SqlClient.SqlClient) => sql`
  INSERT INTO swarms (swarm_id, thread_id, status, revision, record_json, created_at)
  VALUES ('swarm', 'chat', 'running', 0, '{}', '2026-12-01T10:00:00.000Z')
`;

it.effect("keeps existing chats, adds only swarm tables and keeps rows when replayed", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const schema = sql<{ readonly name: string; readonly sql: string | null }>`
      SELECT name, sql FROM sqlite_master WHERE tbl_name NOT LIKE 'swarm%' ORDER BY name
    `;
    yield* runMigrations({ toMigrationInclusive: 157 });
    yield* sql`
      INSERT INTO projection_projects (
        project_id, kind, title, workspace_root, scripts_json, created_at, updated_at
      ) VALUES (
        'project', 'project', 'Paper', '/workspace/paper', '[]',
        '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z'
      )
    `;
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, created_at, updated_at,
        runtime_mode, interaction_mode, env_mode
      ) VALUES (
        'chat', 'project', 'Related work', '2026-12-01T10:00:00.000Z',
        '2026-12-01T10:00:00.000Z', 'full-access', 'default', 'local'
      )
    `;
    yield* sql`
      INSERT INTO projection_thread_messages (
        message_id, thread_id, role, text, is_streaming, sequence, created_at, updated_at
      ) VALUES (
        'message', 'chat', 'user', '整理相关工作', 0, 1,
        '2026-12-01T10:00:01.000Z', '2026-12-01T10:00:01.000Z'
      )
    `;
    const chats = sql<{ readonly project: string; readonly title: string; readonly text: string }>`
      SELECT p.title AS project, t.title AS title, m.text AS text
      FROM projection_thread_messages m
      JOIN projection_threads t ON t.thread_id = m.thread_id
      JOIN projection_projects p ON p.project_id = t.project_id
    `;
    const before = yield* schema;
    yield* runMigrations({ toMigrationInclusive: 158 });
    assert.deepEqual(yield* schema, before);
    assert.deepEqual(yield* chats, [
      { project: "Paper", title: "Related work", text: "整理相关工作" },
    ]);
    const recorded = yield* sql<{ readonly name: string }>`
      SELECT name FROM effect_sql_migrations WHERE migration_id = 158
    `;
    assert.deepEqual(recorded, [{ name: "Swarms" }]);

    yield* insertSwarm(sql);
    yield* migration;
    const rows = yield* sql<{ readonly id: string }>`SELECT swarm_id AS id FROM swarms`;
    assert.deepEqual(rows, [{ id: "swarm" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
