import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { createFactorySchema, FACTORY_SCHEMA_OBJECTS } from "../factory/factorySchema.ts";

// This fork merges upstream, whose migrator skips every id up to the highest recorded, so a
// fork-only numbered migration breaks startup on a later merge. Fork schema goes in here instead.

// The retired folder tag index; its triggers would otherwise keep writing on every thread update.
const RETIRED_THREAD_TAG_TRIGGERS = [
  "orchestration_v2_projection_thread_tags_insert",
  "orchestration_v2_projection_thread_tags_update",
  "orchestration_v2_projection_thread_tags_delete",
];
const RETIRED_THREAD_TAG_TABLE = "orchestration_v2_projection_thread_tags";
const RETIRED_OBJECTS = [...RETIRED_THREAD_TAG_TRIGGERS, RETIRED_THREAD_TAG_TABLE];

// A row once the server turned the retired folder tags into thread groups, so it never runs again.
export const FOLDER_GROUP_CONVERSION_TABLE = "fork_folder_group_conversion";

const countPresent = Effect.fn("forkSchema.countPresent")(function* (
  objects: ReadonlyArray<string>,
) {
  const sql = yield* SqlClient.SqlClient;
  const present = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_schema WHERE name IN ${sql.in(objects)}
  `;
  return present.length;
});

export const hasForkSchema = Effect.fn("forkSchema.hasForkSchema")(function* () {
  return (
    (yield* countPresent(FACTORY_SCHEMA_OBJECTS)) === FACTORY_SCHEMA_OBJECTS.length &&
    (yield* countPresent([FOLDER_GROUP_CONVERSION_TABLE])) === 1 &&
    (yield* countPresent(RETIRED_OBJECTS)) === 0
  );
});

export const ensureForkSchema = Effect.fn("forkSchema.ensureForkSchema")(function* () {
  const sql = yield* SqlClient.SqlClient;
  if ((yield* countPresent(RETIRED_OBJECTS)) > 0) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const trigger of RETIRED_THREAD_TAG_TRIGGERS) {
          yield* sql.unsafe(`DROP TRIGGER IF EXISTS ${trigger}`);
        }
        yield* sql.unsafe(`DROP TABLE IF EXISTS ${RETIRED_THREAD_TAG_TABLE}`);
      }),
    );
  }
  if ((yield* countPresent(FACTORY_SCHEMA_OBJECTS)) !== FACTORY_SCHEMA_OBJECTS.length) {
    yield* sql.withTransaction(createFactorySchema());
  }
  yield* sql.unsafe(
    `CREATE TABLE IF NOT EXISTS ${FOLDER_GROUP_CONVERSION_TABLE} (converted_at TEXT NOT NULL)`,
  );
});
