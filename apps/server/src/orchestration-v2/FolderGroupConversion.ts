// oxlint-disable-next-line effecttsgo/node-builtin-import -- a sync hash gives one folder the same group id on every machine
import * as NodeCrypto from "node:crypto";

import { CommandId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { FOLDER_GROUP_CONVERSION_TABLE } from "../persistence/forkSchema.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { canShareGroup } from "./threadGroups.ts";

const folderGroupId = (folder: string) =>
  `folder-${NodeCrypto.createHash("sha256").update(folder).digest("hex").slice(0, 32)}`;

/**
 * Turns the fork's retired folders (a thread's first tag outside `hiddenThreadTags`) into thread
 * groups, once per database: tags added after it are plain tags.
 */
export const convertFolderTags = Effect.fn("FolderGroupConversion.convertFolderTags")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const marked = yield* sql.unsafe(`SELECT 1 FROM ${FOLDER_GROUP_CONVERSION_TABLE} LIMIT 1`);
  if (marked.length > 0) return;
  yield* convertOnce();
  yield* sql.unsafe(`INSERT INTO ${FOLDER_GROUP_CONVERSION_TABLE} (converted_at) VALUES (?)`, [
    DateTime.formatIso(yield* DateTime.now),
  ]);
});

const convertOnce = Effect.fnUntraced(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const current = yield* settings.getSettings;
  const hidden = new Set(current.hiddenThreadTags.map((tag) => tag.trim()));
  const threads = [
    ...(yield* orchestrator.getShellSnapshot({ location: "active" })).threads,
    ...(yield* orchestrator.getShellSnapshot({ location: "archive" })).threads,
  ];
  const foldered = threads.flatMap((thread) => {
    const folder = thread.group
      ? undefined
      : (thread.tags ?? []).find((tag) => tag.trim() !== "" && !hidden.has(tag.trim()));
    return folder === undefined ? [] : [{ thread, folder }];
  });
  const convertible = foldered.filter(({ thread }) => canShareGroup(thread));
  if (foldered.length === 0) return;
  // The orchestrator refuses group edits while the Labs setting is off.
  if (convertible.length > 0 && !current.threadGroupsEnabled) {
    yield* settings.updateSettings({ threadGroupsEnabled: true });
  }
  let failed = 0;
  for (const { thread, folder } of convertible) {
    const name = folder.trim();
    yield* orchestrator
      .dispatch({
        type: "thread.group.set",
        commandId: CommandId.make(`folder-group:${thread.id}`),
        threadId: thread.id,
        group: { id: folderGroupId(name), name },
        expectedGroup: null,
      })
      .pipe(
        Effect.andThen(
          orchestrator.dispatch({
            type: "thread.tag.set",
            commandId: CommandId.make(`folder-untag:${thread.id}`),
            threadId: thread.id,
            tag: folder,
            tagged: false,
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            failed += 1;
          }).pipe(Effect.andThen(Effect.logWarning(`Folder of thread ${thread.id}`, cause))),
        ),
      );
  }
  yield* Effect.log(
    `Converted ${convertible.length - failed} folder threads to thread groups; skipped ${
      foldered.length - convertible.length
    } subagent, delegated or workflow threads; ${failed} failed`,
  );
});

export const layer = Layer.effectDiscard(
  convertFolderTags().pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("Could not convert folders to thread groups", cause),
    ),
  ),
);
