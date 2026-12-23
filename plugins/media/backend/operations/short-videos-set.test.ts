import { expect } from "bun:test";

import { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

import { execution } from "../../tests/backend/automations/automation-test-utils";
import definition from "./short-videos-set.sandbox";

const rows = (items: readonly unknown[]) => ({
	items,
	type: "rows",
	pageInfo: { limit: 100, hasMore: false, nextCursor: null },
});

const set = (count: number, date: string, recorded: readonly string[]) =>
	runSandboxTestScript(
		definition,
		{ date, count, app: "TikTok" },
		defineSandboxTestHost(definition.manifest, {
			executeRyotql: (document) =>
				Effect.gen(function* () {
					const { queries } = yield* Schema.decodeEffect(RyotQLDocument)(
						bindTestRequest(document),
					).pipe(Effect.orDie);
					if ("mediaLibrary" in queries) {
						return { data: { mediaLibrary: rows([{ entityId: "library" }]) } };
					}
					return "records" in queries
						? { data: { records: rows(recorded.map((id) => ({ id }))) } }
						: { data: { [Object.keys(queries)[0] ?? ""]: rows([{ revision: 7 }]) } };
				}),
		}),
		{ ...execution, startedAt: "2026-05-02T09:00:00.000Z" },
	).pipe(Effect.map(({ changes }) => changes?.events));

it.live(
	"replaces every record of an app's day with one count, or with none for zero",
	() =>
		Effect.gen(function* () {
			expect(yield* set(12, "2026-05-01", ["synced", "logged"])).toMatchObject({
				changes: [
					{ kind: "delete", eventId: "logged" },
					{
						kind: "update",
						item: { eventId: "synced", patch: { properties: { set: { count: 12 } } } },
					},
				],
			});
			expect(yield* set(0, "2026-05-01", ["synced", "logged"])).toMatchObject({
				changes: [
					{ kind: "delete", eventId: "synced" },
					{ kind: "delete", eventId: "logged" },
				],
			});
		}),
	testTimeout,
);

it.live(
	"records a new day at noon and today no later than now",
	() =>
		Effect.gen(function* () {
			expect(yield* set(12, "2026-05-01", [])).toMatchObject({
				changes: [
					{
						kind: "create",
						occurredAt: "2026-05-01T12:00:00.000Z",
						entity: { kind: "existing", entityId: "library" },
						properties: { count: 12, app: "TikTok", calendarDate: "2026-05-01" },
					},
				],
			});
			expect(yield* set(12, "2026-05-02", [])).toMatchObject({
				changes: [{ kind: "create", occurredAt: "2026-05-02T09:00:00.000Z" }],
			});
		}),
	testTimeout,
);
