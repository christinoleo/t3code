// oxlint-disable effecttsgo/node-builtin-import -- one database file in a temp dir, opened by two server starts.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const threadTagObjects = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE name LIKE 'orchestration_v2_projection_thread_tags%'
  `;
  return rows.map((row) => row.name);
});

// What the retired folder tag index left in a database.
const createRetiredTagIndex = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE orchestration_v2_projection_thread_tags (
      thread_id TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY (thread_id, tag)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE INDEX orchestration_v2_projection_thread_tags_tag_idx
    ON orchestration_v2_projection_thread_tags(tag, thread_id)
  `;
  yield* sql`
    CREATE TRIGGER orchestration_v2_projection_thread_tags_delete
    AFTER DELETE ON orchestration_v2_projection_threads
    BEGIN
      DELETE FROM orchestration_v2_projection_thread_tags WHERE thread_id = old.thread_id;
    END
  `;
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("fork schema", (it) => {
  it.effect("drops the retired thread tag index and keeps the factory tables", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* createRetiredTagIndex;
      yield* sql`
        INSERT INTO factory_tasks (
          scope, number, kind, state, title, body, author_json, created_at, updated_at
        ) VALUES ('marker', 1, 'build', 'ready', 'x', '', '{}', '', '')
      `;
      yield* runMigrations();
      assert.deepEqual(yield* threadTagObjects, []);
      assert.deepEqual(yield* sql`SELECT scope FROM factory_tasks`, [{ scope: "marker" }]);
    }),
  );

  it.effect("leaves a current fork schema alone on a second startup", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const schema = () => sql`SELECT type, name, sql FROM sqlite_schema ORDER BY name`;
      yield* runMigrations();
      const before = yield* schema();
      assert.deepEqual(yield* runMigrations(), []);
      assert.deepEqual(yield* schema(), before);
    }),
  );
});

it.effect("a server start on a current database drops a leftover tag index", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-fork-schema-"));
  const persistence = () =>
    SqlitePersistence.layerFromPath(NodePath.join(tempDir, "state.sqlite")).pipe(
      Layer.provide(NodeServices.layer),
    );
  return Effect.gen(function* () {
    yield* createRetiredTagIndex.pipe(Effect.provide(persistence()));
    assert.deepEqual(yield* threadTagObjects.pipe(Effect.provide(persistence())), []);
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});
