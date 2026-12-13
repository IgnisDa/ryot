import { expect } from "bun:test";

import { DbError } from "@ryot-io/contract/errors";
import type {
	IngestionBatch,
	IngestionCapture,
	IngestionScope,
} from "@ryot-io/contract/modules/imports/ingestion";
import { ImportRunId, IntegrationId, UserId } from "@ryot-io/contract/schema/brands";
import { genericImportChunkOperationIds } from "@ryot-io/plugin-backend-sdk/imports";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { anyOf, objectContaining } from "@ryot-io/testing/matchers";
import { randomUuid } from "@ryot-io/testing/random";
import { makeRecordingTracer, recordedStatements } from "@ryot-io/testing/recording-tracer";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { layer } from "@voila.dev/effect-bun-test";
import { asc, eq, inArray, sql } from "drizzle-orm";
import { DateTime, Effect, Layer, type Tracer } from "effect";

import { IntegrationsRepository } from "#modules/integrations/repository";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import {
	beginIngestionRetirement,
	pluginRepositoriesLayer,
} from "#modules/plugins/store.test-support";
import { isUniqueConstraintError } from "#platform/db/errors";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { ingestionTestSource } from "./ingestion.test-support";
import { ImportsRepository } from "./repository";
import { UpgradeReportService } from "./upgrade-report";

const userId = UserId.make("ingestion-owner");
const integrationId = IntegrationId.make("ingestion-integration");
const acceptedAt = new Date("2026-10-01T00:00:00.000Z");
const deadline = new Date("2026-10-08T00:00:00.000Z");
const pins = {
	scriptId: "script",
	pluginRevisionId: null,
	executionId: "source-owner",
	pluginConfigRevisionId: null,
};
const plan = { selection: {}, operation: "collect" };
const reasons = [{ key: "endpoint", code: "configuration-required" as const }];

const seed = Layer.effectDiscard(
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		yield* session.run((db) =>
			db.insert(tables.user).values({ id: userId, name: "Owner", email: "ingestion@example.test" }),
		);
		yield* session.run((db) =>
			db
				.insert(tables.integration)
				.values({
					userId,
					lot: "sink",
					id: integrationId,
					provider: "data-json",
					providerSpecifics: {},
					clientProviderSpecifics: {},
					webhookToken: "ingestion-webhook",
					extraSettings: { disableOnContinuousErrors: false },
				}),
		);
	}),
);

const blockedRun = Effect.fn(function* () {
	const runId = yield* (yield* DatabaseSession).transaction(
		(yield* ImportsRepository).createBlockedRun({
			userId,
			acceptedAt,
			integrationId,
			inputSummary: {},
			source: "data-json",
			blockReasons: reasons,
			pluginInstallationId: null,
		}),
	);
	return { runId, userId } satisfies IngestionScope;
});

const runningRun = Effect.fn(function* () {
	const scope = yield* blockedRun();
	const repository = yield* ImportsRepository;
	expect(yield* repository.releaseBlocked({ plan, pins, scope, now: acceptedAt })).toBe(true);
	expect(yield* repository.startIngestion({ scope, startedAt: acceptedAt })).toBe(true);
	return scope;
});

const capture: IngestionCapture = {
	ordinal: 0,
	state: "captured",
	phase: "collection",
	id: "source-page-0",
	checkpoint: { next: "page-1" },
	payload: { byteSize: 42, checksum: "checksum", locator: "opaque-object" },
};
const batch: IngestionBatch = {
	ordinal: 0,
	summary: [],
	id: "batch-0",
	state: "pending",
	captureId: capture.id,
	inputFingerprint: "batch-input",
};
const summary = [
	{
		unit: "entries",
		recordKind: "logged-entry",
		counts: { created: 2, updated: 0, skipped: 3, unchanged: 1, unsuccessful: 1 },
	},
];

layer(
	seed.pipe(
		Layer.provideMerge(IntegrationsRepository.layer),
		Layer.provideMerge(
			pluginRepositoriesLayer.pipe(Layer.provideMerge(PluginConfigEncryptionKey.layer)),
		),
		Layer.provideMerge(ImportsRepository.layer),
		Layer.provideMerge(UpgradeReportService.layer),
		Layer.provideMerge(isolatedDatabaseLayer("ingestion_repository")),
	),
)((test) => {
	test.effect(
		"preserves committed destinations through cancellation, deletion and filtered paging",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const report = yield* UpgradeReportService;
				const other = UserId.make("upgrade-other");
				yield* session.run((db) =>
					db
						.insert(tables.user)
						.values({ id: other, name: "Other", email: "upgrade@example.test" }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values({ userId, id: "target", name: "Target", entitySchemaSlug: "target" }),
				);
				yield* session.run((db) =>
					db
						.insert(tables.event)
						.values({
							userId,
							id: "written",
							entityId: "target",
							occurredAt: acceptedAt,
							eventSchemaSlug: "entry",
						}),
				);
				yield* session.run((db) =>
					db
						.insert(tables.upgradeOutcome)
						.values(
							Array.from({ length: 53 }, (_, index) => ({
								name: "Sample",
								sourceKind: "fixture",
								sourceId: String(index),
								admissionKey: "upgrade",
								status: "pending" as const,
								operationId: String(index),
								category: "activity" as const,
								userId: index === 52 ? other : userId,
							})),
						),
				);
				const run = yield* session.transaction(
					repository.createManualRun({
						userId,
						inputSummary: {},
						source: "fixture",
						admissionKey: "upgrade",
						pluginInstallationId: null,
					}),
				);
				const scope = { userId, runId: run.id };
				yield* session.transaction(repository.pinIngestion({ plan, pins, scope }));
				yield* repository.startIngestion({ scope, startedAt: acceptedAt });
				const transfer = session.transaction(
					repository.recordTransferredEvents(scope, [{ operationId: "0", eventId: "written" }]),
				);
				yield* transfer;
				yield* transfer;
				expect((yield* report.list(userId, {})).totals).toEqual({
					omitted: 0,
					pending: 51,
					attention: 0,
					transferred: 1,
				});
				yield* repository.cancelIngestion(scope);
				yield* session.transaction(
					repository.settleIngestion({ scope, status: "cancelled", finishedAt: deadline }),
				);
				yield* session.run((db) =>
					db.delete(tables.importRun).where(eq(tables.importRun.id, run.id)),
				);
				const result = yield* report.list(userId, { status: "transferred" });
				expect(result.totals).toEqual({ pending: 0, omitted: 0, attention: 51, transferred: 1 });
				expect(result.rows).toMatchObject([
					{ reason: null, entityId: "target", status: "transferred" },
				]);
				const first = yield* report.list(userId, { status: "attention" });
				expect(first.nextOffset).toBe(50);
				expect(first.rows).toHaveLength(50);
				const last = yield* report.list(userId, { offset: 50, status: "attention" });
				expect(last.nextOffset).toBeNull();
				expect(last.rows).toMatchObject([
					{ remedy: "imports", reason: { key: "upgrade.reason.stopped" } },
				]);
				expect((yield* report.list(other, {})).totals).toEqual({
					pending: 1,
					omitted: 0,
					attention: 0,
					transferred: 0,
				});
			}),
		testTimeout,
	);
	test.effect.each([
		{
			timezone: "UTC",
			deadline: "2026-10-29T06:27:50.994Z",
			acceptedAt: new Date("2026-10-22T06:27:50.994Z"),
		},
		{
			timezone: "Europe/Berlin",
			deadline: "2026-10-29T06:27:50.994Z",
			acceptedAt: new Date("2026-10-22T06:27:50.994Z"),
		},
		{
			timezone: "Europe/Berlin",
			deadline: "2026-04-01T06:27:50.994Z",
			acceptedAt: new Date("2026-03-25T06:27:50.994Z"),
		},
		{
			timezone: "America/New_York",
			deadline: "2026-11-05T06:27:50.994Z",
			acceptedAt: new Date("2026-10-29T06:27:50.994Z"),
		},
		{
			timezone: "America/New_York",
			deadline: "2026-03-12T06:27:50.994Z",
			acceptedAt: new Date("2026-03-05T06:27:50.994Z"),
		},
		{
			timezone: "Pacific/Auckland",
			deadline: "2026-10-01T06:27:50.994Z",
			acceptedAt: new Date("2026-09-24T06:27:50.994Z"),
		},
		{
			timezone: "Australia/Lord_Howe",
			deadline: "2026-10-08T06:27:50.994Z",
			acceptedAt: new Date("2026-10-01T06:27:50.994Z"),
		},
	])(
		"$timezone acceptance at $acceptedAt preserves the exact seven-day blocked deadline",
		({ timezone, acceptedAt: receivedAt, deadline: expectedDeadline }) =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const runId = yield* database.transaction(
					Effect.gen(function* () {
						yield* database.run((db) =>
							db.execute(sql`select set_config('TimeZone', ${timezone}, true)`),
						);
						return yield* repository.createBlockedRun({
							userId,
							integrationId,
							inputSummary: {},
							source: "data-json",
							blockReasons: reasons,
							acceptedAt: receivedAt,
							pluginInstallationId: null,
						});
					}),
				);
				const scope = { runId, userId } satisfies IngestionScope;
				const deadlineAt = DateTime.makeUnsafe(expectedDeadline);

				expect(yield* repository.getIngestionRun(scope)).toMatchObject({
					status: "blocked",
					blockDeadline: expectedDeadline,
				});
				expect(
					yield* repository.expireBlocked({
						scope,
						now: DateTime.toDateUtc(DateTime.subtract(deadlineAt, { milliseconds: 1 })),
					}),
				).toBe(false);
				expect(
					yield* repository.expireBlocked({ scope, now: DateTime.toDateUtc(deadlineAt) }),
				).toBe(true);
			}),
		testTimeout,
	);
	test.effect(
		"rejects extending a blocked run acceptance deadline",
		() =>
			Effect.gen(function* () {
				const scope = yield* blockedRun();
				const database = yield* DatabaseSession;
				const error = yield* Effect.flip(
					database.run((db) =>
						db
							.update(tables.importRun)
							.set({ blockDeadline: new Date(deadline.getTime() + 1) })
							.where(eq(tables.importRun.id, scope.runId)),
					),
				);
				expect(error).toMatchObject({
					code: "23514",
					_tag: "DbError",
					constraint: "import_run_block_check",
				});
			}),
		testTimeout,
	);
	test.effect(
		"encrypts prepared release state and binds it to its ingestion scope",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const scope = yield* blockedRun();
				const releasePlan = { ...plan, selection: { provider: "provider" } };
				const marker = "prepared-release-private-value";
				const preparedRelease = {
					plan: releasePlan,
					entitlement: "pro" as const,
					state: {
						...ingestionTestSource,
						sourcePayload: { credential: marker },
						executionSettings: {
							userSettings: { timezone: "Pacific/Auckland" },
							integration: {
								minimumProgress: 10,
								maximumProgress: 90,
								providerSpecifics: { token: marker, provider: "provider" },
							},
						},
					},
				};
				const releasePins = {
					executionId: `${scope.runId}-import`,
					scriptId: ingestionTestSource.workflowScriptId,
					pluginRevisionId: ingestionTestSource.pluginRevision.revisionId,
					pluginConfigRevisionId: ingestionTestSource.pluginRevision.configRevisionId,
				};

				yield* database.transaction(
					repository.reserveIngestionPins(scope, releasePins, preparedRelease),
				);
				const [storedRun] = yield* database.run((db) =>
					db
						.select({ preparedRelease: tables.importRun.preparedRelease })
						.from(tables.importRun)
						.where(eq(tables.importRun.id, scope.runId))
						.limit(1),
				);
				assert(storedRun?.preparedRelease);
				expect(storedRun.preparedRelease).toEqual<unknown>(
					objectContaining({
						plan: releasePlan,
						entitlement: "pro" as const,
						state: objectContaining({
							keyId: anyOf(String),
							nonce: anyOf(String),
							ciphertext: anyOf(String),
						}),
					}),
				);
				expect(stableStringify(storedRun.preparedRelease)).not.toContain(marker);
				expect(stableStringify(storedRun.preparedRelease)).not.toContain("Pacific/Auckland");
				expect(yield* repository.getPreparedRelease(scope)).toEqual(preparedRelease);

				const otherScope = yield* blockedRun();
				yield* database.run((db) =>
					db
						.update(tables.importRun)
						.set({ pins: releasePins, preparedRelease: storedRun.preparedRelease })
						.where(eq(tables.importRun.id, otherScope.runId)),
				);
				const crossScope = yield* Effect.exit(repository.getPreparedRelease(otherScope));
				expect(crossScope._tag).toBe("Failure");
			}),
		testTimeout,
	);

	test.effect(
		"arbitrates competing deliveries until committed application settles and releases failed owners",
		() =>
			Effect.gen(function* () {
				const repository = yield* ImportsRepository;
				const database = yield* DatabaseSession;
				const first = yield* blockedRun();
				const second = yield* blockedRun();
				for (const scope of [first, second]) {
					expect(yield* repository.releaseBlocked({ plan, pins, scope, now: acceptedAt })).toBe(
						true,
					);
				}
				const starts = yield* Effect.forEach(
					[first, second],
					(scope) =>
						database.transaction(
							repository.startIntegrationIngestion({ scope, integrationId, startedAt: acceptedAt }),
						),
					{ concurrency: "unbounded" },
				);
				expect(starts.filter(Boolean)).toHaveLength(1);
				const winner = starts[0] ? first : second;
				const waiting = starts[0] ? second : first;
				expect(
					yield* repository.startIntegrationIngestion({
						scope: winner,
						integrationId,
						startedAt: acceptedAt,
					}),
				).toBe(true);
				expect(
					yield* repository.startIntegrationIngestion({
						integrationId,
						scope: waiting,
						startedAt: acceptedAt,
					}),
				).toBe(false);
				expect(
					yield* repository.settleIngestion({
						scope: winner,
						status: "failed",
						finishedAt: acceptedAt,
					}),
				).toBe(true);
				expect(
					yield* repository.startIntegrationIngestion({
						integrationId,
						scope: waiting,
						startedAt: acceptedAt,
					}),
				).toBe(true);
				expect(
					yield* repository.settleIngestion({
						scope: waiting,
						status: "completed",
						finishedAt: acceptedAt,
					}),
				).toBe(true);
			}),
		testTimeout,
	);
	test.effect(
		"starts competing deliveries in acceptance order",
		() =>
			Effect.gen(function* () {
				const repository = yield* ImportsRepository;
				const database = yield* DatabaseSession;
				const runs = [yield* blockedRun(), yield* blockedRun()];
				const [earlier, later] = (yield* database.run((db) =>
					db
						.select({ runId: tables.importRun.id })
						.from(tables.importRun)
						.where(
							inArray(
								tables.importRun.id,
								runs.map(({ runId }) => runId),
							),
						)
						.orderBy(asc(tables.importRun.createdAt), asc(tables.importRun.id)),
				)).map(({ runId }) => runs.find((run) => run.runId === runId));
				assert(earlier && later);
				for (const scope of [earlier, later]) {
					expect(yield* repository.releaseBlocked({ plan, pins, scope, now: acceptedAt })).toBe(
						true,
					);
				}
				const start = (scope: IngestionScope) =>
					repository.startIntegrationIngestion({ scope, integrationId, startedAt: acceptedAt });
				expect(yield* start(later)).toBe(false);
				expect(yield* start(earlier)).toBe(true);
				expect(
					yield* repository.settleIngestion({
						scope: earlier,
						status: "completed",
						finishedAt: acceptedAt,
					}),
				).toBe(true);
				expect(yield* start(later)).toBe(true);
			}),
		testTimeout,
	);
	test.effect(
		"expiry and cancellation retire a prepared release without extending its acceptance deadline",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const retained = {
					...pins,
					scriptId: ingestionTestSource.workflowScriptId,
					pluginRevisionId: ingestionTestSource.pluginRevision.revisionId,
					pluginConfigRevisionId: ingestionTestSource.pluginRevision.configRevisionId,
				};
				for (const terminal of ["expired", "cancelled"] as const) {
					const scope = yield* blockedRun();
					yield* database.transaction(
						repository.reserveIngestionPins(scope, retained, {
							plan,
							entitlement: null,
							state: ingestionTestSource,
						}),
					);
					if (terminal === "expired") {
						expect(yield* repository.expireBlocked({ scope, now: deadline })).toBe(true);
					} else {
						yield* repository.cancelIngestion(scope);
						yield* repository.settleIngestion({
							scope,
							status: "cancelled",
							finishedAt: acceptedAt,
						});
					}
					expect(
						yield* repository.releaseBlocked({ plan, scope, pins: retained, now: acceptedAt }),
					).toBe(false);
					expect((yield* repository.getIngestionRun(scope))?.blockDeadline).toBe(
						deadline.toISOString(),
					);
					const run = { runId: scope.runId, userId: scope.userId };
					const settled = yield* repository.getRunById(run);
					expect(yield* repository.releaseIngestionPins(scope)).toBe(true);
					expect(yield* repository.getPreparedRelease(scope)).toBeNull();
					expect((yield* repository.getRunById(run))?.updatedAt).toBe(settled?.updatedAt);
				}
			}),
		testTimeout,
	);
	test.effect(
		"retains the prepared release atomically, rejects replanning, and preserves the original deadline",
		() =>
			Effect.gen(function* () {
				const scope = yield* blockedRun();
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const retained = {
					...pins,
					scriptId: ingestionTestSource.workflowScriptId,
					pluginRevisionId: ingestionTestSource.pluginRevision.revisionId,
					pluginConfigRevisionId: ingestionTestSource.pluginRevision.configRevisionId,
				};
				const prepared = { plan, entitlement: null, state: ingestionTestSource };
				yield* database.transaction(repository.reserveIngestionPins(scope, retained, prepared));
				expect(yield* repository.getPreparedRelease(scope)).toEqual(prepared);
				expect(
					yield* repository.releaseBlocked({
						scope,
						pins: retained,
						now: acceptedAt,
						plan: { selection: {}, operation: "changed" },
					}),
				).toBe(false);
				assertExitFails(
					yield* Effect.exit(
						database.transaction(
							repository.reserveIngestionPins(
								scope,
								{ ...retained, pluginConfigRevisionId: "changed" },
								prepared,
							),
						),
					),
					new DbError({ message: "Ingestion pin reservation changed" }),
				);
				expect(
					yield* repository.releaseBlocked({ plan, scope, pins: retained, now: acceptedAt }),
				).toBe(true);
				expect((yield* repository.getIngestionRun(scope))?.blockDeadline).toBe(
					deadline.toISOString(),
				);
			}),
		testTimeout,
	);
	test.effect(
		"fences admission and release before integration deletion even when admission raced retirement",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				const integrations = yield* IntegrationsRepository;
				const id = IntegrationId.make("retiring-integration");
				yield* database.run((db) =>
					db
						.insert(tables.integration)
						.values({
							id,
							userId,
							lot: "sink",
							provider: "data-json",
							providerSpecifics: {},
							clientProviderSpecifics: {},
							webhookToken: "retiring-token",
							extraSettings: { disableOnContinuousErrors: false },
						}),
				);
				const admit = repository.createBlockedRun({
					userId,
					acceptedAt,
					inputSummary: {},
					integrationId: id,
					source: "data-json",
					blockReasons: reasons,
					pluginInstallationId: null,
				});
				const accepted = yield* database.transaction(admit);
				const acceptedScope = { userId, runId: accepted };
				const reservation = {
					ordinal: 0,
					checkpoint: null,
					id: "released-page",
					recoveryBytes: "YQ==",
					captureState: "sealed" as const,
					inputFingerprint: "fingerprint",
					capturePhase: "collection" as const,
					payload: { byteSize: 1, locator: "owned", checksum: "checksum" },
				};
				const unrelated = yield* blockedRun();
				yield* database.transaction(
					Effect.gen(function* () {
						yield* repository.reservePayload(acceptedScope, reservation);
						yield* repository.reservePayload(acceptedScope, {
							...reservation,
							ordinal: 1,
							id: "live-page",
						});
						yield* repository.reservePayload(unrelated, reservation);
					}),
				);
				yield* repository.releasePayloadReservation(acceptedScope, reservation.id);
				yield* repository.releasePayloadReservation(unrelated, reservation.id);
				const [admission] = yield* Effect.all(
					[
						Effect.exit(database.transaction(admit)),
						database.transaction(integrations.beginRetirement({ userId, integrationId: id })),
					],
					{ concurrency: "unbounded" },
				);
				assertExitFails(
					yield* Effect.exit(database.transaction(admit)),
					new DbError({ message: "Integration ingestion owner has retired" }),
				);
				assertExitFails(
					yield* Effect.exit(integrations.deleteForUser({ userId, integrationId: id })),
					new DbError({ message: "Integration retirement cleanup is incomplete" }),
				);
				expect(
					yield* repository.releaseBlocked({
						pins,
						plan,
						now: acceptedAt,
						scope: { userId, runId: accepted },
					}),
				).toBe(false);
				if (admission._tag === "Success") {
					const scope = { userId, runId: admission.value };
					expect(yield* repository.releaseBlocked({ pins, plan, scope, now: acceptedAt })).toBe(
						false,
					);
					const retired = yield* database.transaction(
						repository.retireRuns({ userId, integrationId: id }),
					);
					expect(retired.map((run) => run.id)).toContain(admission.value);
					expect((yield* repository.getIngestionRun(scope))?.status).toBe("cancelling");
				}
				for (const run of yield* database.transaction(
					repository.retireRuns({ userId, integrationId: id }),
				)) {
					yield* repository.settleIngestion({
						status: "cancelled",
						finishedAt: acceptedAt,
						scope: { userId, runId: ImportRunId.make(run.id) },
					});
				}
				yield* integrations.deleteForUser({
					integrationId: id,
					userId: UserId.make("other-owner"),
				});
				expect(
					yield* repository.getPayloadReservation(acceptedScope, reservation.id),
				).not.toBeNull();
				assertExitFails(
					yield* Effect.exit(integrations.deleteForUser({ userId, integrationId: id })),
					new DbError({ message: "Integration retirement cleanup is incomplete" }),
				);
				expect(
					yield* repository.getPayloadReservation(acceptedScope, reservation.id),
				).not.toBeNull();
				expect(yield* repository.getPayloadReservation(acceptedScope, "live-page")).toMatchObject({
					released: false,
					payload: reservation.payload,
				});
				yield* repository.releasePayloadReservation(acceptedScope, "live-page");
				yield* integrations.deleteForUser({ userId, integrationId: id });
				expect(yield* integrations.getForUser({ userId, integrationId: id })).toBeNull();
				expect(yield* repository.getIngestionRun(acceptedScope)).toBeNull();
				expect(yield* repository.getPayloadReservation(unrelated, reservation.id)).toMatchObject({
					released: true,
				});
			}),
		testTimeout,
	);
	test.effect(
		"fences manual admission before installation cleanup and retains its locator owners",
		() =>
			Effect.gen(function* () {
				const database = yield* DatabaseSession;
				const repository = yield* ImportsRepository;
				yield* database.run((db) =>
					db
						.insert(tables.plugin)
						.values({
							status: "inactive",
							id: "retiring-plugin",
							packageId: ingestionTestSource.pluginRevision.packageId,
						}),
				);
				yield* database.run((db) =>
					db
						.insert(tables.pluginInstallation)
						.values({ userId, id: "retiring-installation", pluginId: "retiring-plugin" }),
				);
				const admit = repository.createManualRun({
					userId,
					inputSummary: {},
					source: "fixture",
					admissionKey: null,
					pluginInstallationId: "retiring-installation",
				});
				const [admission] = yield* Effect.all(
					[
						Effect.exit(database.transaction(admit)),
						database.transaction(beginIngestionRetirement(userId, "retiring-installation")),
					],
					{ concurrency: "unbounded" },
				);
				assertExitFails(
					yield* Effect.exit(database.transaction(admit)),
					new DbError({ message: "Installation ingestion owner has retired" }),
				);
				const retired = yield* database.transaction(
					repository.retireRuns({ userId, pluginInstallationId: "retiring-installation" }),
				);
				if (admission._tag === "Success") {
					expect(retired.map((run) => run.id)).toContain(admission.value.id);
				}
			}),
		testTimeout,
	);
	test.effect(
		"releases once, keeps the fixed deadline, and does not expire a released delivery",
		() =>
			Effect.gen(function* () {
				const scope = yield* blockedRun();
				const repository = yield* ImportsRepository;
				const releases = yield* Effect.all(
					[
						repository.releaseBlocked({ plan, pins, scope, now: acceptedAt }),
						repository.releaseBlocked({ plan, pins, scope, now: acceptedAt }),
					],
					{ concurrency: "unbounded" },
				);
				expect(releases.filter(Boolean)).toHaveLength(1);
				expect(yield* repository.expireBlocked({ scope, now: deadline })).toBe(false);
				const run = yield* repository.getIngestionRun(scope);
				expect(run).toMatchObject({
					plan,
					pins,
					blockReasons: [],
					status: "pending",
					blockDeadline: deadline.toISOString(),
				});
				expect(yield* repository.startIngestion({ scope, startedAt: deadline })).toBe(true);
				expect(yield* repository.startIngestion({ scope, startedAt: deadline })).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"expiry wins over release at the exact deadline and records a setup reason",
		() =>
			Effect.gen(function* () {
				const scope = yield* blockedRun();
				const repository = yield* ImportsRepository;
				expect(yield* repository.expireBlocked({ scope, now: acceptedAt })).toBe(false);
				yield* (yield* DatabaseSession).transaction(repository.publishCapture(scope, capture));
				const results = yield* Effect.all(
					[
						repository.releaseBlocked({ plan, pins, scope, now: deadline }),
						repository.expireBlocked({ scope, now: deadline }),
					],
					{ concurrency: "unbounded" },
				);
				expect(results).toEqual([false, true]);
				expect(yield* repository.getIngestionRun(scope)).toMatchObject({
					status: "expired",
					blockReasons: reasons,
					finishedAt: deadline.toISOString(),
					expiryReason: "setup-deadline-expired",
				});
				expect(yield* repository.cancelIngestion(scope)).toBe(false);
				expect(yield* repository.releaseCapture(scope, capture.id)).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"selects one winner between blocked cancellation and expiry",
		() =>
			Effect.gen(function* () {
				const scope = yield* blockedRun();
				const repository = yield* ImportsRepository;
				const winners = yield* Effect.all(
					[repository.cancelIngestion(scope), repository.expireBlocked({ scope, now: deadline })],
					{ concurrency: "unbounded" },
				);
				expect(winners.filter(Boolean)).toHaveLength(1);
				expect(yield* repository.releaseBlocked({ plan, pins, scope, now: acceptedAt })).toBe(
					false,
				);
				expect(yield* repository.startIngestion({ scope, startedAt: acceptedAt })).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"arbitrates release against cancellation and start against cancellation",
		() =>
			Effect.gen(function* () {
				const repository = yield* ImportsRepository;
				const scope = yield* blockedRun();
				const results = yield* Effect.all(
					[
						repository.releaseBlocked({ plan, pins, scope, now: acceptedAt }),
						repository.cancelIngestion(scope),
					],
					{ concurrency: "unbounded" },
				);
				expect(results[1]).toBe(true);
				expect(yield* repository.getIngestionRun(scope)).toMatchObject({ status: "cancelling" });
				const pending = yield* blockedRun();
				yield* repository.releaseBlocked({ plan, pins, scope: pending, now: acceptedAt });
				const starts = yield* Effect.all(
					[
						repository.startIngestion({ scope: pending, startedAt: acceptedAt }),
						repository.cancelIngestion(pending),
					],
					{ concurrency: "unbounded" },
				);
				expect(starts[1]).toBe(true);
				expect(yield* repository.getIngestionRun(pending)).toMatchObject({ status: "cancelling" });
				expect(yield* repository.startIngestion({ scope: pending, startedAt: acceptedAt })).toBe(
					false,
				);
			}),
		testTimeout,
	);

	test.effect(
		"fences other users on reads and transitions",
		() =>
			Effect.gen(function* () {
				const scope = yield* blockedRun();
				const repository = yield* ImportsRepository;
				const denied = { ...scope, userId: UserId.make("other-user") };
				expect(yield* repository.getIngestionRun(denied)).toBeNull();
				expect(yield* repository.getIngestionRunControl(denied)).toBeNull();
				expect(
					yield* repository.releaseBlocked({ plan, pins, scope: denied, now: acceptedAt }),
				).toBe(false);
				expect(yield* repository.expireBlocked({ scope: denied, now: deadline })).toBe(false);
				expect(yield* repository.cancelIngestion(denied)).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"reads live execution control with one statement regardless of report size",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				for (const size of [0, 25]) {
					if (size > 0) {
						yield* session.transaction(
							Effect.gen(function* () {
								yield* repository.publishCapture(scope, capture);
								for (let ordinal = 0; ordinal < size; ordinal++) {
									const item = { ...batch, ordinal, id: `control-batch-${ordinal}` };
									yield* repository.registerBatch(scope, item, []);
									yield* repository.startBatch(scope, item.id);
									yield* repository.projectBatch(scope, { ...item, summary, state: "applied" });
									yield* repository.putActivity(scope, {
										wait: null,
										completed: 1,
										parentId: null,
										unit: "records",
										kind: "writing",
										exactTotal: null,
										state: "running",
										batchId: item.id,
										id: `control-activity-${ordinal}`,
										lastAdvancedAt: acceptedAt.toISOString(),
									});
								}
							}),
						);
					}
					const spans: Tracer.Span[] = [];
					const control = yield* repository
						.getIngestionRunControl(scope)
						.pipe(Effect.withTracer(makeRecordingTracer(spans)));
					const statements = recordedStatements(spans);
					expect(statements).toHaveLength(1);
					expect(statements[0]).toContain('from "import_run"');
					expect(statements[0]).not.toMatch(/import_item|import_activity/);
					expect(control).toMatchObject({ plan, pins, id: scope.runId, status: "running" });
					expect(control).not.toHaveProperty("summary");
					expect(control).not.toHaveProperty("activities");
				}
				const report = yield* repository.getIngestionRun(scope);
				expect(report?.activities).toHaveLength(25);
				expect(report?.summary).toEqual([
					{
						unit: "entries",
						recordKind: "logged-entry",
						counts: { updated: 0, created: 50, skipped: 75, unchanged: 25, unsuccessful: 25 },
					},
				]);
				yield* repository.cancelIngestion(scope);
				expect((yield* repository.getIngestionRunControl(scope))?.status).toBe("cancelling");
			}),
		testTimeout,
	);

	test.effect(
		"publishes immutable captures, rejects ordinal collisions, and seals collection",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				expect(yield* session.transaction(repository.publishCapture(scope, capture))).toBe(true);
				expect(yield* session.transaction(repository.publishCapture(scope, capture))).toBe(false);
				for (const changed of [
					{ ...capture, ordinal: 1 },
					{ ...capture, phase: "application" as const },
				]) {
					const exit = yield* Effect.exit(
						session.transaction(repository.publishCapture(scope, changed)),
					);
					assertExitFails(exit, new DbError({ message: "Capture identity conflict" }));
				}
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.publishCapture(scope, {
								...capture,
								payload: { byteSize: 1, locator: "changed", checksum: "changed" },
							}),
						),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.publishCapture(scope, { ...capture, id: "same-ordinal" }),
						),
					))._tag,
				).toBe("Failure");
				yield* session.transaction(repository.sealCollection(scope));
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.publishCapture(scope, { ...capture, ordinal: 1, id: "late-page" }),
						),
					))._tag,
				).toBe("Failure");
				expect(yield* repository.listCaptures(scope)).toEqual([{ data: capture }]);
			}),
		testTimeout,
	);

	test.effect(
		"registers outcome-less intents and failures so another batch cannot reuse them",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				yield* session.transaction(repository.publishCapture(scope, capture));
				const operationIds = genericImportChunkOperationIds({
					failures: [
						{
							itemIndex: 1,
							unit: "entries",
							recordKind: "entry",
							sourceLabel: "Record",
							operationId: "failed-entry",
							sourceIdentifier: "record-1",
						},
					],
					items: [
						{
							events: [],
							itemIndex: 0,
							relationships: [],
							recordId: "record-0",
							sourceLabel: "Record",
							sourceIdentifier: "record-0",
							subjectEntityAlias: "subject",
							entities: [
								{
									properties: {},
									name: "Subject",
									alias: "subject",
									operationId: "support-entity",
									entitySchemaSlug: "supporting",
								},
							],
						},
					],
				});
				yield* session.transaction(repository.registerBatch(scope, batch, operationIds));
				const [stored] = yield* session.run((db) =>
					db
						.select({ operationIds: tables.importItem.operationIds })
						.from(tables.importItem)
						.where(eq(tables.importItem.id, batch.id))
						.limit(1),
				);
				expect(stored?.operationIds).toEqual(["failed-entry", "support-entity"]);
				const failure = yield* Effect.flip(
					session.transaction(
						repository.registerBatch(scope, { ...batch, ordinal: 1, id: "batch-1" }, [
							"support-entity",
						]),
					),
				);
				expect(failure.message).toBe("Ingestion operation belongs to another batch");
			}),
		testTimeout,
	);

	test.effect(
		"starts a batch once with one update and retains only started owners",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				yield* session.transaction(repository.publishCapture(scope, capture));
				yield* session.transaction(repository.registerBatch(scope, batch, []));
				expect(yield* repository.hasStartedBatch(scope)).toBe(false);
				for (const changed of [
					{ ...batch, ordinal: 1 },
					{ ...batch, captureId: "changed-capture" },
				]) {
					assertExitFails(
						yield* Effect.exit(session.transaction(repository.registerBatch(scope, changed, []))),
						new DbError({ message: "Batch identity conflict" }),
					);
					assertExitFails(
						yield* Effect.exit(
							session.transaction(repository.projectBatch(scope, { ...changed, state: "applied" })),
						),
						new DbError({ message: "Batch identity conflict" }),
					);
				}
				const spans: Tracer.Span[] = [];
				expect(
					yield* session
						.transaction(repository.startBatch(scope, batch.id))
						.pipe(Effect.withTracer(makeRecordingTracer(spans))),
				).toBe(true);
				const updates = recordedStatements(spans).filter((text) =>
					text.startsWith('update "import_item"'),
				);
				expect(updates).toHaveLength(1);
				expect(yield* repository.listBatches(scope)).toEqual([
					{ result: null, data: { ...batch, state: "applying" } },
				]);
				expect(yield* repository.hasStartedBatch(scope)).toBe(true);
				expect(yield* session.transaction(repository.startBatch(scope, batch.id))).toBe(false);
				expect(yield* session.transaction(repository.startBatch(scope, "missing"))).toBe(false);
				yield* session.transaction(repository.projectBatch(scope, { ...batch, state: "applied" }));
				expect(yield* session.transaction(repository.startBatch(scope, batch.id))).toBe(false);
				expect(yield* repository.hasStartedBatch(scope)).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"cancellation before batch start leaves its pending owner unstarted",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				yield* session.transaction(repository.publishCapture(scope, capture));
				yield* session.transaction(repository.registerBatch(scope, batch, []));
				expect(yield* repository.cancelIngestion(scope)).toBe(true);
				const exit = yield* Effect.exit(
					session.transaction(repository.startBatch(scope, batch.id)),
				);
				assertExitFails(exit, new DbError({ message: "Ingestion owner is not active" }));
				expect(yield* repository.listBatches(scope)).toEqual([{ data: batch, result: null }]);
				expect(yield* repository.hasStartedBatch(scope)).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"rolls back registration and batch start together",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				yield* session.transaction(repository.publishCapture(scope, capture));
				const error = new DbError({ message: "Admission failed" });
				const exit = yield* Effect.exit(
					session.transaction(
						Effect.gen(function* () {
							yield* repository.registerBatch(scope, batch, []);
							expect(yield* repository.startBatch(scope, batch.id)).toBe(true);
							return yield* error;
						}),
					),
				);
				assertExitFails(exit, error);
				expect(yield* repository.listBatches(scope)).toEqual([]);
				expect(yield* repository.hasStartedBatch(scope)).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"projects batch results once while cancelling and preserves them through terminal cleanup",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				yield* session.transaction(repository.publishCapture(scope, capture));
				yield* session.transaction(repository.registerBatch(scope, batch, []));
				expect(yield* session.transaction(repository.registerBatch(scope, batch, []))).toBe(false);
				expect(yield* session.transaction(repository.startBatch(scope, batch.id))).toBe(true);
				expect(yield* session.transaction(repository.startBatch(scope, batch.id))).toBe(false);
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.registerBatch(scope, { ...batch, inputFingerprint: "changed" }, []),
						),
					))._tag,
				).toBe("Failure");
				expect(yield* repository.releaseCapture(scope, capture.id)).toBe(false);
				expect(yield* repository.cancelIngestion(scope)).toBe(true);
				expect(yield* repository.hasStartedBatch(scope)).toBe(true);
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.publishCapture(scope, { ...capture, ordinal: 1, id: "late" }),
						),
					))._tag,
				).toBe("Failure");
				const applied = { ...batch, summary, state: "applied" as const };
				expect(yield* session.transaction(repository.projectBatch(scope, applied))).toBe(true);
				expect(yield* session.transaction(repository.projectBatch(scope, applied))).toBe(false);
				expect(
					(yield* Effect.exit(
						session.transaction(repository.projectBatch(scope, { ...applied, summary: [] })),
					))._tag,
				).toBe("Failure");
				expect(
					yield* repository.settleIngestion({ scope, status: "completed", finishedAt: deadline }),
				).toBe(false);
				expect(
					yield* repository.settleIngestion({ scope, status: "cancelled", finishedAt: deadline }),
				).toBe(true);
				expect(yield* repository.releaseCapture(scope, capture.id)).toBe(true);
				expect(yield* repository.releaseCapture(scope, capture.id)).toBe(true);
				expect(yield* repository.listCaptures(scope)).toEqual([
					{ data: { ...capture, payload: null, state: "released" } },
				]);
				expect(yield* repository.getIngestionRun(scope)).toMatchObject({
					summary,
					status: "cancelled",
				});
			}),
		testTimeout,
	);

	test.effect(
		"keeps source-unit activities monotonic and enforces run-local parent and capture references",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const other = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const activity = {
					id: "read",
					wait: null,
					completed: 1,
					batchId: null,
					parentId: null,
					exactTotal: null,
					unit: "source-pages",
					kind: "reading" as const,
					state: "running" as const,
					lastAdvancedAt: acceptedAt.toISOString(),
				};
				yield* session.transaction(repository.putActivity(scope, activity));
				for (const changed of [
					{ ...activity, batchId: "changed-batch" },
					{ ...activity, parentId: "changed-parent" },
				]) {
					const exit = yield* Effect.exit(
						session.transaction(repository.putActivity(scope, changed)),
					);
					assertExitFails(exit, new DbError({ message: "Activity identity or progress conflict" }));
				}
				expect(
					(yield* Effect.exit(
						session.transaction(repository.putActivity(scope, { ...activity, unit: "entries" })),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* Effect.exit(
						session.transaction(repository.putActivity(scope, { ...activity, completed: 0 })),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.putActivity(scope, { ...activity, completed: 2, exactTotal: 1 }),
						),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.putActivity(other, { ...activity, id: "child", parentId: activity.id }),
						),
					))._tag,
				).toBe("Failure");
				yield* session.transaction(
					repository.putActivity(scope, { ...activity, completed: 2, exactTotal: 2 }),
				);
				yield* session.transaction(repository.publishCapture(scope, capture));
				assertExitFails(
					yield* Effect.exit(session.transaction(repository.registerBatch(other, batch, []))),
					new DbError({ message: "Batch capture is not published" }),
				);
				assertExitFails(
					yield* Effect.exit(
						session.transaction(
							repository.putActivity(scope, { ...activity, id: "for-batch", batchId: "missing" }),
						),
					),
					new DbError({ message: "Activity batch is unavailable" }),
				);
				expect(yield* repository.getIngestionRun(scope)).toMatchObject({
					activities: [{ ...activity, completed: 2, exactTotal: 2 }],
				});
				expect(yield* repository.deleteIngestionReport(scope)).toBe(false);
				yield* repository.cancelIngestion(scope);
				yield* repository.settleIngestion({ scope, status: "cancelled", finishedAt: deadline });
				yield* repository.releaseCapture(scope, capture.id);
				expect(yield* repository.releaseIngestionPins(scope)).toBe(true);
				expect(yield* repository.deleteIngestionReport(scope)).toBe(true);
				expect(yield* repository.listCaptures(scope)).toEqual([]);
				expect(yield* repository.getIngestionRun(scope)).toBeNull();
			}),
		testTimeout,
	);

	test.effect(
		"keeps operation identity independent of batch identity and requires committed item evidence",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const outcome = {
					reason: null,
					unit: "entries",
					recordKind: "event",
					result: "created" as const,
					operationId: "record-7:event-0",
					inputFingerprint: "operation-input",
					attribution: { sourceLabel: "Item", recordId: "record-7", sourceIdentifier: "source-id" },
				};
				expect(yield* session.transaction(repository.recordOutcome(scope, outcome))).toBe(true);
				expect(yield* session.transaction(repository.recordOutcome(scope, outcome))).toBe(false);
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.recordOutcome(scope, { ...outcome, inputFingerprint: "changed" }),
						),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* repository.getOutcomes(scope, [outcome.operationId])).get(outcome.operationId),
				).toEqual(outcome);
				const issue = {
					recordKind: "event",
					id: "record-7:warning",
					severity: "warning" as const,
					operationId: outcome.operationId,
					attribution: outcome.attribution,
					reason: { key: null, code: "provider-unavailable" },
				};
				expect(yield* session.transaction(repository.recordIssue(scope, issue))).toBe(true);
				expect(yield* session.transaction(repository.recordIssue(scope, issue))).toBe(false);
				expect(yield* repository.listIssues({ scope, limit: 10 })).toEqual([{ data: issue }]);
				expect(yield* repository.listIssues({ scope, limit: 10, after: issue.id })).toEqual([]);
				const run = yield* repository.getIngestionRun(scope);
				assert(run);
				expect(run.summary).toEqual([]);
			}),
		testTimeout,
	);
	test.effect(
		"seals collected inputs while allowing prepared application captures and requires their applied batches",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const sourceCapture = { ...capture, ordinal: 64 };
				yield* session.transaction(repository.publishCapture(scope, sourceCapture));
				yield* session.transaction(repository.sealCollection(scope));
				expect(yield* repository.isIngestionApplied(scope)).toBe(true);
				const prepared = { ...sourceCapture, id: "prepared", phase: "application" as const };
				expect(yield* session.transaction(repository.publishCapture(scope, prepared))).toBe(true);
				expect(yield* repository.pageCaptures(scope, null, 100)).toEqual([{ data: sourceCapture }]);
				expect(yield* repository.isIngestionApplied(scope)).toBe(false);
				const preparedBatch = { ...batch, captureId: prepared.id };
				yield* session.transaction(repository.registerBatch(scope, preparedBatch, []));
				yield* session.transaction(
					repository.projectBatch(scope, { ...preparedBatch, state: "applied" }),
				);
				expect(yield* repository.isIngestionApplied(scope)).toBe(true);
			}),
		testTimeout,
	);
	test.effect(
		"arbitrates completed admission against rollback without replacing a retained pin",
		() =>
			Effect.gen(function* () {
				const scope = yield* blockedRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				yield* repository.releaseBlocked({ plan, pins, scope, now: acceptedAt });
				expect(yield* repository.claimAdmissionAbort(scope)).toBe(false);
				expect((yield* repository.getIngestionRun(scope))?.pins).toEqual(pins);
				const pending = yield* session.transaction(
					repository.createManualRun({
						userId,
						inputSummary: {},
						source: "fixture",
						admissionKey: null,
						pluginInstallationId: null,
					}),
				);
				const pendingScope = { ...scope, runId: pending.id };
				yield* session.transaction(repository.reserveIngestionPins(pendingScope, pins));
				expect(yield* repository.claimAdmissionAbort(pendingScope)).toBe(true);
				expect(yield* repository.pinIngestion({ plan, pins, scope: pendingScope })).toBe(false);
				expect(
					(yield* Effect.exit(
						session.transaction(repository.reserveIngestionPins(pendingScope, pins)),
					))._tag,
				).toBe("Failure");
			}),
		testTimeout,
	);
	test.effect(
		"keeps the first durable reservation across concurrent encrypted-byte proposals",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const proposal = {
					ordinal: 33,
					id: "envelope",
					checkpoint: null,
					recoveryBytes: "ZW5jcnlwdGVk",
					captureState: "sealed" as const,
					inputFingerprint: "same-plaintext",
					capturePhase: "collection" as const,
					payload: { byteSize: 9, locator: "original-object", checksum: "original-ciphertext" },
				};
				const values = yield* Effect.all(
					[
						session.transaction(repository.reservePayload(scope, proposal)),
						session.transaction(
							repository.reservePayload(scope, {
								...proposal,
								payload: {
									...proposal.payload,
									locator: "other-object",
									checksum: "other-ciphertext",
								},
							}),
						),
					],
					{ concurrency: 2 },
				);
				expect(values[0].payload).toEqual(values[1].payload);
				expect(yield* repository.listPayloadReservations(scope)).toHaveLength(1);
				expect(
					(yield* Effect.exit(
						session.transaction(
							repository.reservePayload(scope, {
								...proposal,
								inputFingerprint: "changed-plaintext",
							}),
						),
					))._tag,
				).toBe("Failure");
			}),
		testTimeout,
	);
	test.effect(
		"reuses the original Data submission under races and preserves changed-document conflict evidence",
		() =>
			Effect.gen(function* () {
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const input = {
					userId,
					integrationId,
					inputSummary: {},
					digest: "document",
					uploadTokenHash: null,
					accountUserId: userId,
					submissionKey: "same-data",
					payload: { byteSize: 10, checksum: "document", locator: "data-object" },
				};
				const admissions = yield* Effect.all(
					[
						session.transaction(
							repository.admitDataSubmission({
								...input,
								runId: ImportRunId.make(yield* randomUuid),
							}),
						),
						session.transaction(
							repository.admitDataSubmission({
								...input,
								runId: ImportRunId.make(yield* randomUuid),
							}),
						),
					],
					{ concurrency: 2 },
				);
				expect(admissions.filter((value) => value.created)).toHaveLength(1);
				expect(admissions[0].runId).toBe(admissions[1].runId);
				const changed = yield* session.transaction(
					repository.admitDataSubmission({
						...input,
						digest: "changed-document",
						runId: ImportRunId.make(yield* randomUuid),
					}),
				);
				expect(changed).toEqual({ created: false, digest: "document", runId: admissions[0].runId });
				const next = yield* session.transaction(
					repository.admitDataSubmission({
						...input,
						submissionKey: "new-data",
						runId: ImportRunId.make(yield* randomUuid),
					}),
				);
				expect(next.created).toBe(true);
				expect(next.runId).not.toBe(changed.runId);
			}),
		testTimeout,
	);
	test.effect(
		"fences a reserved publication before dispatch when retirement wins",
		() =>
			Effect.gen(function* () {
				const scope = yield* runningRun();
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const reservation = {
					ordinal: 64,
					checkpoint: null,
					id: "pending-page",
					recoveryBytes: "YQ==",
					captureState: "sealed" as const,
					inputFingerprint: "fingerprint",
					capturePhase: "collection" as const,
					payload: { byteSize: 1, locator: "owned", checksum: "checksum" },
				};
				yield* session.transaction(repository.reservePayload(scope, reservation));
				yield* session.transaction(repository.stopPayloadWrites(scope));
				expect(yield* repository.getPayloadReservation(scope, reservation.id)).toMatchObject({
					retiring: true,
					writeStarted: false,
				});
				expect(
					(yield* Effect.exit(
						session.transaction(repository.startPayloadWrite(scope, reservation.id)),
					))._tag,
				).toBe("Failure");
				expect(
					(yield* Effect.exit(session.transaction(repository.reservePayload(scope, reservation))))
						._tag,
				).toBe("Failure");
			}),
		testTimeout,
	);
	test.effect(
		"finds the run an admission key started, admitted once its plan is pinned, and keeps one per user, source and key",
		() =>
			Effect.gen(function* () {
				const repository = yield* ImportsRepository;
				const session = yield* DatabaseSession;
				const start = (source: string, admissionKey: null | string) =>
					session.transaction(
						repository.createManualRun({
							userId,
							source,
							admissionKey,
							inputSummary: {},
							pluginInstallationId: null,
						}),
					);
				const find = repository.findRunByAdmissionKey({
					userId,
					source: "fixture",
					admissionKey: "part",
				});
				const run = yield* start("fixture", "part");
				expect(yield* find).toEqual({ id: run.id, admitted: false });
				expect(
					yield* repository.pinIngestion({ plan, pins, scope: { userId, runId: run.id } }),
				).toBe(true);
				expect(yield* find).toEqual({ id: run.id, admitted: true });
				expect(
					isUniqueConstraintError("import_run_admission_key_unique")(
						yield* Effect.flip(start("fixture", "part")),
					),
				).toBe(true);
				yield* start("other", "part");
				yield* start("fixture", null);
				yield* start("fixture", null);
				expect(
					yield* repository.findRunByAdmissionKey({
						userId,
						source: "fixture",
						admissionKey: "other-part",
					}),
				).toBeNull();
			}),
		testTimeout,
	);
});
