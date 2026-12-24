import { expect } from "bun:test";

import { ImportRunId, IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { DateTime, Effect, Layer } from "effect";

import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer, makeConfigProviderLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { IntegrationsRepository } from "./repository";

const services = IntegrationsRepository.layer.pipe(
	Layer.provideMerge(PluginConfigEncryptionKey.layer),
	Layer.provide(makeAppConfigLayer()),
	Layer.provideMerge(isolatedDatabaseLayer("integration_health")),
	Layer.provideMerge(makeConfigProviderLayer()),
);

const seedIntegration = Effect.fn(function* (id: string) {
	const database = yield* DatabaseSession;
	const userId = UserId.make(id);
	const integrationId = IntegrationId.make(`${id}-integration`);
	yield* database.run((db) =>
		db.insert(tables.user).values({ name: id, id: userId, email: `${id}@example.test` }),
	);
	yield* database.run((db) =>
		db
			.insert(tables.integration)
			.values({
				userId,
				lot: "sink",
				id: integrationId,
				provider: "data-json",
				providerSpecifics: {},
				clientProviderSpecifics: {},
				webhookToken: `${id}-webhook`,
				extraSettings: { disableOnContinuousErrors: true },
				failuresCountedFrom: DateTime.toDateUtc(DateTime.makeUnsafe("2026-09-22T00:00:00.000Z")),
			}),
	);
	return { userId, integrationId };
});

layer(services)((test) => {
	test.effect(
		"ignores setup deliveries while retaining successful and cancelled streak boundaries",
		() =>
			Effect.gen(function* () {
				const owner = yield* seedIntegration("health-history");
				const database = yield* DatabaseSession;
				const repository = yield* IntegrationsRepository;
				const timestamp = DateTime.makeUnsafe("2026-09-23T00:00:00.000Z");
				const records = [
					{ status: "failed", failureReason: { code: "source-fetch-failed" } },
					{ status: "failed", failureReason: { code: "provider-details-failed" } },
					{ status: "completed" },
					{ status: "failed", failureReason: { code: "database-commit-failed" } },
					{ status: "failed", failureReason: { code: "event-policy-failed" } },
					{ status: "cancelled" },
					{ status: "expired", expiryReason: "setup-deadline-expired" },
					{ status: "blocked", blockReasons: [{ key: "token", code: "configuration-required" }] },
					{ status: "failed", failureReason: { code: "integration-disabled" } },
					{ status: "failed", failureReason: { entitlement: "pro", code: "entitlement-required" } },
					{
						status: "failed",
						failureReason: { code: "queue-unavailable", operation: "integration-webhook" },
					},
				] satisfies Partial<typeof tables.importRun.$inferInsert>[];
				for (const [index, record] of records.entries()) {
					const createdAt = DateTime.toDateUtc(DateTime.add(timestamp, { seconds: index }));
					yield* database.run((db) =>
						db
							.insert(tables.importRun)
							.values({
								...owner,
								...record,
								createdAt,
								source: "data-json",
								integrationLot: "sink",
								blockDeadline:
									record.status === "blocked"
										? DateTime.toDateUtc(DateTime.add(DateTime.makeUnsafe(createdAt), { days: 7 }))
										: null,
							}),
					);
				}
				expect(yield* repository.listRecentHealthStatuses(owner)).toEqual([
					{ status: "cancelled" },
					{ status: "failed" },
					{ status: "failed" },
					{ status: "completed" },
					{ status: "failed" },
				]);
				expect(
					yield* repository.listRecentHealthStatuses({
						...owner,
						userId: UserId.make("other-owner"),
					}),
				).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"restarts the failure count when the integration is saved",
		() =>
			Effect.gen(function* () {
				const owner = yield* seedIntegration("health-saved");
				const database = yield* DatabaseSession;
				const repository = yield* IntegrationsRepository;
				const failedRun = Effect.fn(function* (id: string, createdAt?: string) {
					yield* database.run((db) =>
						db
							.insert(tables.importRun)
							.values({
								...owner,
								id,
								status: "failed",
								source: "data-json",
								integrationLot: "sink",
								failureReason: { code: "source-fetch-failed" },
								createdAt:
									createdAt === undefined
										? undefined
										: DateTime.toDateUtc(DateTime.makeUnsafe(createdAt)),
							}),
					);
					return ImportRunId.make(id);
				});
				const earlier = yield* failedRun("before-save", "2026-09-23T00:00:00.000Z");
				expect(yield* repository.listRecentHealthStatuses(owner)).toEqual([{ status: "failed" }]);
				expect(yield* repository.disableForUserIfEnabled({ ...owner, importRunId: earlier })).toBe(
					true,
				);

				yield* repository.updateForUser({ ...owner, isDisabled: false });
				expect(yield* repository.listRecentHealthStatuses(owner)).toEqual([]);
				expect(yield* repository.disableForUserIfEnabled({ ...owner, importRunId: earlier })).toBe(
					false,
				);

				const later = yield* failedRun("after-save");
				expect(yield* repository.listRecentHealthStatuses(owner)).toEqual([{ status: "failed" }]);
				expect(yield* repository.disableForUserIfEnabled({ ...owner, importRunId: later })).toBe(
					true,
				);
			}),
		testTimeout,
	);

	test.effect(
		"keeps the actual newest successful finish time during replay and out-of-order sink completion",
		() =>
			Effect.gen(function* () {
				const owner = yield* seedIntegration("health-finish");
				const repository = yield* IntegrationsRepository;
				const older = DateTime.toDateUtc(DateTime.makeUnsafe("2026-09-23T12:00:00.000Z"));
				const newer = DateTime.toDateUtc(DateTime.makeUnsafe("2026-09-23T13:00:00.000Z"));
				yield* repository.recordRunFinished({ ...owner, finishedAt: newer });
				yield* repository.recordRunFinished({ ...owner, finishedAt: older });
				yield* repository.recordRunFinished({ ...owner, finishedAt: newer });
				yield* repository.recordRunFinished({
					...owner,
					userId: UserId.make("other-owner"),
					finishedAt: DateTime.toDateUtc(DateTime.makeUnsafe("2026-09-24T00:00:00.000Z")),
				});
				expect((yield* repository.getForUser(owner))?.lastFinishedAt).toBe(newer.toISOString());
			}),
		testTimeout,
	);
});
