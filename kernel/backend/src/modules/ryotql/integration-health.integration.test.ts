import { expect } from "bun:test";

import { UserId } from "@ryot-io/contract/schema/brands";
import {
	integrationsRecipe,
	selfPausedIntegrationsRecipe,
} from "@ryot-io/ryotql-recipes/integrations";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { DateTime, Effect, Layer, Result } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { user } from "#schema/tables/auth";
import { importIssue, importRun, integration } from "#schema/tables/imports";
import { makeAppConfigLayer, makeConfigProviderLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLService } from "./service";

const testLayer = RyotQLService.layer.pipe(
	Layer.provide(unavailableComputedQueriesLayer),
	Layer.provideMerge(isolatedDatabaseLayer("integration_health_projection")),
	Layer.provide(makeConfigProviderLayer()),
);

const minute = (minutes: number) =>
	DateTime.toDateUtc(DateTime.add(DateTime.makeUnsafe("2026-09-22T00:00:00.000Z"), { minutes }));

const issueDetail = { namespace: "plugin", key: "test.service-refused-the-key" } as const;

type SeededRun = { readonly refused?: true } & Pick<
	typeof importRun.$inferInsert,
	"status" | "failureReason" | "autoDisabledAt"
>;

const seedIntegration = Effect.fn(function* (
	id: string,
	isDisabled: boolean,
	runs: readonly SeededRun[],
) {
	const database = yield* DatabaseSession;
	yield* database.run((db) =>
		db
			.insert(integration)
			.values({
				id,
				isDisabled,
				lot: "sink",
				userId: "owner",
				provider: "data-json",
				providerSpecifics: {},
				webhookToken: `${id}-token`,
				clientProviderSpecifics: {},
				failuresCountedFrom: minute(2),
				extraSettings: { disableOnContinuousErrors: true },
			}),
	);
	for (const [index, { refused, ...run }] of runs.entries()) {
		const runId = `${id}-${index}`;
		yield* database.run((db) =>
			db
				.insert(importRun)
				.values({
					...run,
					id: runId,
					userId: "owner",
					integrationId: id,
					source: "data-json",
					integrationLot: "sink",
					createdAt: minute(index),
				}),
		);
		if (refused) {
			yield* database.run((db) =>
				db
					.insert(importIssue)
					.values({
						runId,
						data: {
							severity: "error",
							recordKind: "entry",
							id: `${runId}-issue`,
							operationId: `${runId}-issue`,
							reason: { key: "service", detail: issueDetail, code: "source-fetch-failed" },
							attribution: {
								recordId: runId,
								sourceLabel: "Item",
								sourceIdentifier: "source-entry",
							},
						},
					}),
			);
		}
	}
});

const failed = { status: "failed", failureReason: { code: "source-fetch-failed" } } as const;

layer(testLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"counts failures as automatic pausing does and forgets those before the last save",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				yield* database.run((db) =>
					db.insert(user).values({ id: "owner", name: "Owner", email: "owner@example.test" }),
				);
				yield* seedIntegration("failing", false, [
					failed,
					failed,
					{ status: "completed" },
					failed,
					{ ...failed, refused: true },
					{ status: "failed", failureReason: { entitlement: "pro", code: "entitlement-required" } },
				]);
				yield* seedIntegration("paused-by-ryot", true, [
					failed,
					failed,
					{ ...failed, autoDisabledAt: minute(3) },
				]);
				yield* seedIntegration("paused-since-saved", true, [
					{ ...failed, autoDisabledAt: minute(1) },
				]);

				const service = yield* RyotQLService;
				const owner = UserId.make("owner");
				const listed = Result.getOrThrow(
					integrationsRecipe.decode(
						yield* service.executeForUser(
							owner,
							null,
							"kernel",
							{
								arguments: {},
								pages: { integrations: { limit: 10 } },
								source: { kind: "inline", document: integrationsRecipe.document },
							},
							"internal",
						),
					),
				);
				const health = new Map(listed.items.map((item) => [String(item.id), item.health]));
				expect(health.get("failing")).toEqual({
					failures: 2,
					pausedItself: false,
					detail: issueDetail,
					reason: { code: "source-fetch-failed" },
				});
				expect(health.get("paused-by-ryot")).toMatchObject({ failures: 1, pausedItself: true });
				expect(health.get("paused-since-saved")).toMatchObject({
					failures: 0,
					pausedItself: false,
				});

				const paused = Result.getOrThrow(
					selfPausedIntegrationsRecipe.decode(
						yield* service.executeForUser(
							owner,
							null,
							"kernel",
							{
								arguments: {},
								pages: { integrations: { limit: 10 } },
								source: { kind: "inline", document: selfPausedIntegrationsRecipe.document },
							},
							"internal",
						),
					),
				);
				expect(paused.map(({ id }) => String(id))).toEqual(["paused-by-ryot"]);
			}),
		testTimeout,
	);
});
