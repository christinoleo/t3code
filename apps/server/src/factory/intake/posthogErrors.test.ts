import { expect, it } from "@effect/vitest";
import {
  FactoryBudgets,
  FactoryIntake,
  FactoryPosthog,
  FactoryProjectSettings,
  ProjectId,
  ServerSettings,
  factoryProjectSettingsOf,
  secretSettingsFields,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientResponse } from "effect/http";

import { posthogErrors } from "./posthogErrors.ts";

const settings = factoryProjectSettingsOf(
  Schema.decodeSync(ServerSettings)({
    factory: { projects: { alpha: { enabled: true, enabledAt: "2026-11-28T10:00:00.000Z" } } },
  }),
  ProjectId.make("alpha"),
);
const project = { id: ProjectId.make("alpha"), scope: "alpha", settings };
const config = { projectUrl: "https://eu.posthog.com/project/42/dashboard", apiKey: "phx_secret" };

const names = new Map<string, string>();
const issue = (name: string, createdAt: string, first_seen: string | null = createdAt) => {
  const time = Date.parse(createdAt).toString(16).padStart(12, "0");
  const id = `${time.slice(0, 8)}-${time.slice(8)}-0000-0000-${String(names.size).padStart(12, "0")}`;
  names.set(id, name);
  return {
    id,
    status: "active",
    name: `TypeError ${name}`,
    description: `Cannot read ${name}`,
    first_seen,
  };
};
type Issue = ReturnType<typeof issue>;
const spike = (id: string, of: Issue, detected_at: string) => ({
  id,
  issue: { id: of.id, name: of.name, description: null },
  detected_at,
  computed_baseline: 2.5,
  current_bucket_value: 40,
});
type Spike = ReturnType<typeof spike>;
const keyOf = (report: { readonly dedupeKey: string }) =>
  report.dedupeKey.replace(/^issue\/(.+)$/, (_, id: string) => `issue/${names.get(id)}`);

/** Lists the way PostHog does: issues newest created first, spikes oldest first from `date_from`. */
const posthog = (
  listed: { issues: Array<Issue>; spikes: Array<Spike> },
  requests: Array<{ url: string; authorization: string | undefined }> = [],
) =>
  HttpClient.make((request) => {
    requests.push({ url: request.url, authorization: request.headers.authorization });
    const url = new URL(request.url);
    const limit = Number(url.searchParams.get("limit"));
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const results = url.pathname.endsWith("/issues/")
      ? listed.issues.toSorted((a, b) => b.id.localeCompare(a.id)).slice(0, limit)
      : listed.spikes
          .filter(
            (each) =>
              Date.parse(each.detected_at) >= Date.parse(url.searchParams.get("date_from")!),
          )
          .toSorted((a, b) => Date.parse(a.detected_at) - Date.parse(b.detected_at))
          .slice(offset, offset + limit);
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ results })));
  });

it.effect("PostHog error intake reports new and spiking errors as untrusted crash data", () =>
  Effect.gen(function* () {
    const fresh = issue("new", "2026-11-28T10:20:00.000Z");
    const old = issue("old", "2026-11-01T00:00:00.000Z");
    const requests: Array<{ url: string; authorization: string | undefined }> = [];
    const source = posthogErrors(
      posthog(
        {
          issues: [fresh, old, issue("unseen", "2026-11-28T10:30:00.000Z", null)],
          spikes: [
            spike("s1", old, "2026-11-28T10:10:00.000Z"),
            spike("s2", fresh, "2026-11-28T10:25:00.000Z"),
            spike("s3", fresh, "2026-11-28T11:30:00.000Z"),
          ],
        },
        requests,
      ),
      () => Effect.succeed({ ...config, projectUrl: "https://eu.posthog.com/project/9/../42/x" }),
    );

    const first = yield* source.poll({ project, cursor: Option.none() });
    const again = yield* source.poll({ project, cursor: Option.fromUndefinedOr(first.cursor) });

    expect(source.trusted).toBe(false);
    expect(first.reports.map(keyOf)).toEqual(["spike/s1", "issue/new", "issue/unseen", "spike/s3"]);
    expect(first.reports[1]!.links).toEqual([
      {
        label: "PostHog issue",
        url: `https://eu.posthog.com/project/42/error-tracking/${fresh.id}`,
      },
    ]);
    expect(again.reports.map(keyOf)).toEqual(["issue/unseen", "spike/s3"]);
    expect(JSON.stringify([first, again])).not.toContain("phx_secret");
    expect(new Set(requests.map((request) => new URL(request.url).pathname))).toEqual(
      new Set([
        "/api/projects/42/error_tracking/issues/",
        "/api/projects/42/error_tracking/spike_events/",
      ]),
    );
    expect(new Set(requests.map((request) => request.authorization))).toEqual(
      new Set(["Bearer phx_secret"]),
    );
  }),
);

it.effect("PostHog error intake files late, crowded and in-flight reports on a later poll", () =>
  Effect.gen(function* () {
    const old = issue("old", "2026-11-01T00:00:00.000Z");
    const listed = {
      issues: [old],
      spikes: [
        ...Array.from({ length: 150 }, (_, n) => spike(`crowd${n}`, old, "2026-11-28T11:00:00Z")),
        spike("after", old, "2026-11-28T12:00:00.000Z"),
      ],
    };
    const source = posthogErrors(posthog(listed), () => Effect.succeed(config));
    const filed = new Set<string>();
    let cursor = Option.none<string>();
    const poll = Effect.gen(function* () {
      const polled = yield* source.poll({ project, cursor });
      for (const report of polled.reports) filed.add(keyOf(report));
      cursor = Option.fromUndefinedOr(polled.cursor);
    });

    yield* poll;
    listed.issues.push(issue("offline", "2026-11-28T14:00:00.000Z", "2026-11-28T11:00:00.000Z"));
    listed.spikes.push(spike("inflight", old, "2026-11-28T12:00:01.000Z"));
    yield* poll;

    expect(filed.size).toBe(153);
    expect([...filed].filter((key) => !key.startsWith("spike/crowd"))).toEqual([
      "spike/after",
      "spike/inflight",
      "issue/offline",
    ]);
  }),
);

it.effect.each([
  { apiKey: "", why: /no PostHog project URL and API key/ },
  { apiKey: "phx_sec\nret", why: /API key has characters no key has/ },
])("PostHog error intake sends nothing and logs why with the key $apiKey", ({ apiKey, why }) => {
  const logged: Array<unknown> = [];
  const logger = Logger.make(({ message }) => logged.push(message));
  const requests: Array<{ url: string; authorization: string | undefined }> = [];
  return Effect.gen(function* () {
    const polled = yield* posthogErrors(posthog({ issues: [], spikes: [] }, requests), () =>
      Effect.succeed({ ...config, apiKey }),
    ).poll({ project, cursor: Option.none() });

    expect(polled).toEqual({ reports: [], cursor: undefined });
    expect(requests).toEqual([]);
    expect(String(logged.flat())).toMatch(why);
  }).pipe(Effect.provide(Logger.layer([logger], { mergeWithExisting: false })));
});

it("keeps the PostHog key out of the project settings every factory run journals", () => {
  expect(secretSettingsFields(FactoryPosthog)).toEqual(["apiKey"]);
  for (const schema of [FactoryProjectSettings, FactoryIntake, FactoryBudgets]) {
    expect(secretSettingsFields(schema)).toEqual([]);
  }
});
