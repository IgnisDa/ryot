import { expect } from "bun:test";

import { SandboxRunError } from "@ryot-io/contract/errors";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import {
	AutomationExecutionId,
	EntityId,
	EntitySchemaSlug,
	SandboxScriptId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, asc, eq } from "drizzle-orm";
import { Context, Effect, Exit, Layer, Ref, Schema } from "effect";
import { WorkflowEngine } from "effect/workflow/WorkflowEngine";

import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import {
	entityPopulationExecutionId,
	EntityPopulationTrigger,
	type PopulationExecution,
	type PopulationRequest,
	userPopulationRequest,
} from "#modules/entities/population-trigger";
import { DomainWriteChecksLive } from "#modules/entities/write-context";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import {
	configureInstallation,
	installForUser,
	updateInstallationHealth,
} from "#modules/plugins/store.test-support";
import { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { ScriptExecutionServiceLive } from "#modules/scripts/layer";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { DatabaseSession } from "#platform/db/session";
import { JobQueue } from "#platform/jobs/queue";
import * as tables from "#schema/tables/combined";
import {
	deferredCompletionsTestLayer,
	makeAppConfigLayer,
	makeWorkflowEngine,
} from "#testing/effect";

import { EntityPopulationJob, ProviderEntityPopulationPayload } from "./population-job";
import { EntityPopulationTriggerLive } from "./population-trigger-live";

const userId = UserId.make("population-trigger-user");
type QueuedExecution = { readonly payload: unknown; readonly executionId: string };

class PopulationFixture extends Context.Service<
	PopulationFixture,
	{
		readonly request: PopulationRequest;
		readonly executionIds: Effect.Effect<ReadonlyArray<string>>;
		readonly executions: Effect.Effect<ReadonlyArray<QueuedExecution>>;
		readonly admissionTransactions: Effect.Effect<ReadonlyArray<boolean>>;
	}
>()(
	"@ryot-io/kernel-backend/modules/entities/providers/population-trigger-live.integration.test/PopulationFixture",
) {}

const triggerLayer = (
	scope: "user" | "system",
	options: {
		readonly unavailable?: boolean;
		readonly globalEntity?: boolean;
		readonly systemSubject?: boolean;
		readonly admissionFails?: boolean;
		readonly staleRequestLookup?: boolean;
	} = {},
) =>
	Layer.unwrap(
		Effect.gen(function* () {
			const session = yield* DatabaseSession;
			yield* session.run((db) =>
				db
					.insert(tables.user)
					.values({ id: userId, name: "Trigger", email: "population-trigger@example.test" }),
			);
			const installed = yield* installRevisionPackage(
				revisionPackage("population-trigger", "one", "record"),
				scope === "user" ? userId : null,
			);
			const installation =
				scope === "user"
					? installed.installation
					: yield* installForUser({ userId, pluginId: installed.pluginId });
			assert(installation);
			const runtime = yield* PluginRuntimeResolver;
			const provider = yield* runtime.findProviderAvailableToUserByReference(userId, {
				slug: "population-trigger-provider",
				owner: definitionOwner(installed.pluginId),
			});
			assert(provider);
			yield* session.run((db) =>
				db
					.insert(tables.entity)
					.values(
						["entity-0", "entity-1", "entity-2"].map((id, index) => ({
							id,
							name: id,
							providerId: provider.id,
							entitySchemaSlug: "record",
							externalId: `record-${index}`,
							entitySchemaPluginId: installed.pluginId,
							userId: options.systemSubject || options.globalEntity ? null : userId,
						})),
					),
			);
			const accountUserId = userId;
			const userCommand = {
				...rootLifecycleCommand({
					source: "api",
					accountUserId,
					lane: "interactive",
					itemIdentity: "populate",
					occurredAt: "2026-09-16T00:00:00.000Z",
					initiator: { id: userId, kind: "user" },
					executionId: AutomationExecutionId.make("populate-entity-1"),
				}),
				writeContext: null,
			};
			let command: PopulationRequest["command"] = userCommand;
			if (options.systemSubject) {
				const script = yield* runtime.resolveDetailsScript(provider.id);
				const subject = { type: "system" as const };
				const pin = yield* (yield* SandboxRepository).getScriptPin(script.id, undefined, subject);
				assert(pin?.pluginRevision);
				const principal = yield* Schema.decodeEffect(ScriptExecutionPrincipal)({ ...pin, subject });
				command = {
					...rootLifecycleCommand({
						lane: "background",
						accountUserId: null,
						itemIdentity: "populate",
						source: "provider-refresh",
						occurredAt: "2026-09-16T00:00:00.000Z",
						initiator: { id: null, kind: "system" },
						executionId: AutomationExecutionId.make("populate-entity-1"),
					}),
					writeContext: principal,
				};
			}
			if (options.unavailable) {
				yield* updateInstallationHealth({
					health: "failed",
					id: installation.id,
					healthReason: "Unavailable fixture",
				});
			}
			const request: PopulationRequest = {
				command,
				externalId: "record-1",
				providerId: provider.id,
				execution: { level: "full" },
				entityId: EntityId.make("entity-1"),
				entitySchemaPluginId: installed.pluginId,
				entitySchemaSlug: EntitySchemaSlug.make("record"),
				userId: options.systemSubject || options.globalEntity ? null : userId,
			};
			const admissionTransactions = yield* Ref.make<ReadonlyArray<boolean>>([]);
			const requestLayer = Layer.effect(
				EnrichmentRequests,
				Effect.gen(function* () {
					const requests = yield* EnrichmentRequests;
					return {
						...requests,
						get: options.staleRequestLookup ? () => Effect.succeed(null) : requests.get,
						ensure: Effect.fnUntraced(function* (input: Parameters<typeof requests.ensure>[0]) {
							const active = yield* session.isTransactionActive;
							yield* Ref.update(admissionTransactions, (all) => [...all, active]);
							const row = yield* requests.ensure(input);
							if (options.admissionFails) {
								return yield* new SandboxRunError({
									kind: "infrastructure",
									message: "Admission failed after persistence",
								});
							}
							return row;
						}),
					};
				}),
			).pipe(Layer.provide(EnrichmentRequests.layer), Layer.provide(deferredCompletionsTestLayer));
			return EntityPopulationTriggerLive.pipe(
				Layer.provide(Layer.merge(ScriptExecutionServiceLive, DomainWriteChecksLive)),
				Layer.provideMerge(requestLayer),
				Layer.provideMerge(JobQueue.layer),
				Layer.provideMerge(Layer.succeed(WorkflowEngine, makeWorkflowEngine())),
				Layer.merge(
					Layer.succeed(PopulationFixture, {
						request,
						admissionTransactions: Ref.get(admissionTransactions),
						executionIds: session
							.run((db) =>
								db
									.select({ executionId: tables.job.key })
									.from(tables.job)
									.where(eq(tables.job.kind, EntityPopulationJob.name))
									.orderBy(asc(tables.job.createdAt)),
							)
							.pipe(
								Effect.orDie,
								Effect.map((rows) => rows.map(({ executionId }) => executionId ?? "")),
							),
						executions: session
							.run((db) =>
								db
									.select({
										executionId: tables.job.key,
										payload: tables.entityEnrichmentRequest.payload,
									})
									.from(tables.job)
									.innerJoin(
										tables.entityEnrichmentRequest,
										eq(tables.entityEnrichmentRequest.id, tables.job.key),
									)
									.where(eq(tables.job.kind, EntityPopulationJob.name))
									.orderBy(asc(tables.job.createdAt)),
							)
							.pipe(
								Effect.orDie,
								Effect.map((rows) =>
									rows.map(({ payload, executionId }) => ({
										payload,
										executionId: executionId ?? "",
									})),
								),
							),
					}),
				),
			);
		}),
	).pipe(Layer.provideMerge(revisionDatabaseLayer), Layer.provide(makeAppConfigLayer()));

layer(triggerLayer("system", { systemSubject: true }))((test) => {
	test.effect(
		"queues a system request under a deterministic ID",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				yield* (yield* EntityPopulationTrigger).request(fixture.request);
				expect((yield* fixture.executions).map(({ executionId }) => executionId)).toEqual([
					entityPopulationExecutionId(fixture.request.entityId, null, fixture.request.execution),
				]);
			}),
		testTimeout,
	);
});

layer(triggerLayer("system", { unavailable: true }))((test) => {
	test.effect(
		"does not enqueue population for an unavailable installation",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				expect(yield* (yield* EntityPopulationTrigger).request(fixture.request)).toBe(false);
				expect(yield* fixture.executions).toEqual([]);
			}),
		testTimeout,
	);
});

for (const scope of ["system", "user"] as const) {
	layer(triggerLayer(scope, { admissionFails: true, systemSubject: scope === "system" }))(
		(test) => {
			test.effect(
				`rolls back ${scope} population admission and registration together`,
				() =>
					Effect.gen(function* () {
						const fixture = yield* PopulationFixture;
						const exit = yield* Effect.exit(
							(yield* EntityPopulationTrigger).request(fixture.request),
						);
						expect(Exit.isFailure(exit)).toBe(true);
						const executionId = entityPopulationExecutionId(
							fixture.request.entityId,
							fixture.request.command.accountUserId,
							fixture.request.execution,
						);
						expect(yield* (yield* EnrichmentRequests).get(executionId)).toBeNull();
						expect(yield* (yield* SandboxWorkflowReferenceRepository).listReferences()).toEqual([]);
						expect(yield* fixture.admissionTransactions).toEqual([true]);
						expect(yield* fixture.executions).toEqual([]);
					}),
				testTimeout,
			);
		},
	);
}

layer(triggerLayer("user"))((test) => {
	test.effect(
		"rolls back population admission when its registration conflicts",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				const references = yield* SandboxWorkflowReferenceRepository;
				const session = yield* DatabaseSession;
				const executionId = entityPopulationExecutionId(
					fixture.request.entityId,
					fixture.request.command.accountUserId,
					fixture.request.execution,
				);
				const pluginId = fixture.request.entitySchemaPluginId;
				assert(pluginId);
				const [task] = yield* session.run((db) =>
					db
						.select({ id: tables.sandboxScript.id, contentHash: tables.sandboxScript.contentHash })
						.from(tables.sandboxScript)
						.innerJoin(
							tables.plugin,
							eq(tables.plugin.activeRevisionId, tables.sandboxScript.pluginRevisionId),
						)
						.where(
							and(
								eq(tables.plugin.id, pluginId),
								eq(tables.sandboxScript.slug, "population-trigger.task"),
							),
						),
				);
				assert(task);
				yield* session.transaction(
					references.registerInTransaction({
						userId,
						pluginId,
						executionId,
						contentHash: task.contentHash,
						scriptId: SandboxScriptId.make(task.id),
					}),
				);
				const registrations = yield* references.listReferences();
				const exit = yield* Effect.exit((yield* EntityPopulationTrigger).request(fixture.request));
				expect(Exit.isFailure(exit)).toBe(true);
				expect(yield* (yield* EnrichmentRequests).get(executionId)).toBeNull();
				expect(yield* references.listReferences()).toEqual(registrations);
				expect(yield* fixture.admissionTransactions).toEqual([true]);
				expect(yield* fixture.executions).toEqual([]);
			}),
		testTimeout,
	);
});

layer(triggerLayer("user", { staleRequestLookup: true }))((test) => {
	test.effect(
		"preserves the running same-ID admission and registration after a stale lookup",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				const trigger = yield* EntityPopulationTrigger;
				const requests = yield* EnrichmentRequests;
				const references = yield* SandboxWorkflowReferenceRepository;
				expect(yield* trigger.request(fixture.request)).toBe(true);
				const [original] = yield* fixture.executions;
				assert(original);
				yield* requests.update(original.executionId, { state: "running" });
				const registrations = yield* references.listReferences();
				expect(registrations.map(({ executionId }) => executionId)).toEqual([original.executionId]);
				const payload = yield* Schema.decodeUnknownEffect(ProviderEntityPopulationPayload)(
					original.payload,
				);
				const pin = payload.command.writeContext?.pluginRevision;
				assert(pin);
				const updated = yield* installRevisionPackage(
					revisionPackage("population-trigger", "two", "record", pin.packageId),
					userId,
				);
				expect(updated.revisionId).not.toBe(pin.revisionId);
				expect(
					yield* trigger.request({
						...fixture.request,
						command: { ...fixture.request.command, occurredAt: "2026-09-17T00:00:00.000Z" },
					}),
				).toBe(true);
				expect(yield* fixture.executionIds).toEqual([original.executionId]);
				expect(yield* references.listReferences()).toEqual(registrations);
				expect(yield* fixture.admissionTransactions).toEqual([true, true]);
			}),
		testTimeout,
	);
});

for (const state of ["succeeded", "failed", "cancelled"] as const) {
	layer(triggerLayer("user", { staleRequestLookup: true }))((test) => {
		test.effect(
			`does not retain a new same-ID registration for a ${state} admission after a stale lookup`,
			() =>
				Effect.gen(function* () {
					const fixture = yield* PopulationFixture;
					const trigger = yield* EntityPopulationTrigger;
					const references = yield* SandboxWorkflowReferenceRepository;
					expect(yield* trigger.request(fixture.request)).toBe(true);
					const [original] = yield* fixture.executions;
					assert(original);
					yield* (yield* EnrichmentRequests).update(original.executionId, { state });
					yield* references.release(original.executionId);
					expect(yield* trigger.request(fixture.request)).toBe(false);
					expect(yield* references.listReferences()).toEqual([]);
					expect(yield* fixture.executionIds).toEqual([original.executionId]);
					expect(yield* fixture.admissionTransactions).toEqual([true, true]);
				}),
			testTimeout,
		);
	});
}

layer(triggerLayer("system"))((test) => {
	test.effect(
		"keeps a user-triggered system provider graph shared",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				yield* (yield* EntityPopulationTrigger).request(fixture.request);
				const [execution] = yield* fixture.executions;
				expect(execution?.payload).toMatchObject({
					level: "full",
					mode: "ensure",
					entityScope: { userId, type: "global" },
					pluginId: fixture.request.entitySchemaPluginId,
					command: {
						writeContext: {
							pluginRevision: { scope: "system", id: fixture.request.entitySchemaPluginId },
						},
					},
				});
			}),
		testTimeout,
	);
});

layer(triggerLayer("system", { globalEntity: true }))((test) => {
	test.effect(
		"populates a global entity as the interested user",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				yield* (yield* EntityPopulationTrigger).request(fixture.request);
				const [execution] = yield* fixture.executions;
				expect(execution?.payload).toMatchObject({
					entityScope: { userId: null, type: "global" },
					command: {
						writeContext: {
							pluginRevision: { scope: "system", id: fixture.request.entitySchemaPluginId },
						},
					},
				});
			}),
		testTimeout,
	);
});

layer(triggerLayer("user"))((test) => {
	test.effect(
		"retains the execution user and exact owner for a private provider graph",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				yield* (yield* EntityPopulationTrigger).request(fixture.request);
				const [execution] = yield* fixture.executions;
				expect(execution?.payload).toMatchObject({
					entityScope: { userId, type: "user" },
					pluginId: fixture.request.entitySchemaPluginId,
					command: {
						writeContext: {
							pluginRevision: {
								scope: "user",
								ownerId: userId,
								id: fixture.request.entitySchemaPluginId,
							},
						},
					},
				});
			}),
		testTimeout,
	);
});

layer(triggerLayer("user"))((test) => {
	test.effect(
		"redispatches the persisted command and pin after a compatible revision and config update",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				const trigger = yield* EntityPopulationTrigger;
				const requests = yield* EnrichmentRequests;
				const references = yield* SandboxWorkflowReferenceRepository;
				expect(yield* trigger.request(fixture.request)).toBe(true);
				const [original] = yield* fixture.executions;
				assert(original);
				const originalRequest = yield* requests.get(original.executionId);
				assert(originalRequest);
				const payload = yield* Schema.decodeUnknownEffect(ProviderEntityPopulationPayload)(
					original.payload,
				);
				const pin = payload.command.writeContext?.pluginRevision;
				assert(pin);
				const registrations = yield* references.listReferences();
				const updated = yield* installRevisionPackage(
					revisionPackage("population-trigger", "two", "record", pin.packageId),
					userId,
				);
				expect(updated.pluginId).toBe<unknown>(fixture.request.entitySchemaPluginId);
				expect(updated.revisionId).not.toBe(pin.revisionId);
				const session = yield* DatabaseSession;
				const configured = yield* session.transaction(
					configureInstallation(updated.installation.id, { token: "later-token" }),
				);
				assert(configured);
				expect(configured.activeConfigRevisionId).not.toBe(pin.configRevisionId);
				expect(
					yield* trigger.request({
						...fixture.request,
						command: { ...fixture.request.command, occurredAt: "2026-09-17T00:00:00.000Z" },
					}),
				).toBe(true);
				expect(yield* fixture.executionIds).toEqual([original.executionId]);
				expect(yield* references.listReferences()).toEqual(registrations);
				const persisted = yield* requests.get(original.executionId);
				expect(persisted?.payload).toEqual(originalRequest.payload);
			}),
		testTimeout,
	);
});

for (const state of ["succeeded", "failed", "cancelled"] as const) {
	layer(triggerLayer("user"))((test) => {
		test.effect(
			`does not redispatch a ${state} request or allocate another registration`,
			() =>
				Effect.gen(function* () {
					const fixture = yield* PopulationFixture;
					const trigger = yield* EntityPopulationTrigger;
					const requests = yield* EnrichmentRequests;
					const references = yield* SandboxWorkflowReferenceRepository;
					expect(yield* trigger.request(fixture.request)).toBe(true);
					const [original] = yield* fixture.executions;
					assert(original);
					yield* requests.update(original.executionId, { state });
					yield* references.release(original.executionId);
					expect(yield* trigger.request(fixture.request)).toBe(false);
					expect(yield* fixture.executionIds).toEqual([original.executionId]);
					expect(yield* references.listReferences()).toEqual([]);
				}),
			testTimeout,
		);
	});
}

layer(triggerLayer("user"))((test) => {
	test.effect(
		"releases duplicate manual retry registrations and preserves the winning retry",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				const trigger = yield* EntityPopulationTrigger;
				const requests = yield* EnrichmentRequests;
				const references = yield* SandboxWorkflowReferenceRepository;
				expect(yield* trigger.request(fixture.request)).toBe(true);
				const [predecessor] = yield* fixture.executions;
				assert(predecessor);
				yield* requests.update(predecessor.executionId, { state: "failed" });
				const winner = yield* userPopulationRequest({
					...fixture.request,
					initiator: userId,
					accountUserId: userId,
					execution: { level: "full", attempt: "winner", retryOf: predecessor.executionId },
				});
				expect(yield* trigger.request(winner)).toBe(true);
				const [, winningExecution] = yield* fixture.executions;
				assert(winningExecution);
				const winningReferences = yield* references.listReferences();
				expect(
					winningReferences.some(({ executionId }) => executionId === winningExecution.executionId),
				).toBe(true);
				const loser = yield* userPopulationRequest({
					...winner,
					initiator: userId,
					accountUserId: userId,
					execution: { ...winner.execution, attempt: "loser" },
				});
				expect(yield* trigger.request(loser)).toBe(false);
				expect(yield* fixture.executionIds).toEqual([
					predecessor.executionId,
					winningExecution.executionId,
				]);
				expect(yield* references.listReferences()).toEqual(winningReferences);
				const losingId = entityPopulationExecutionId(
					loser.entityId,
					loser.command.accountUserId,
					loser.execution,
				);
				expect(yield* requests.get(losingId)).toBeNull();
			}),
		testTimeout,
	);
});

layer(triggerLayer("system"))((test) => {
	test.effect(
		"brings a queued population forward when a person opens its entity, asking again or joining it",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				const trigger = yield* EntityPopulationTrigger;
				const session = yield* DatabaseSession;
				const request = (
					index: number,
					lane: "background" | "interactive",
					execution: PopulationExecution,
				) =>
					Effect.flatMap(
						userPopulationRequest({
							lane,
							execution,
							initiator: userId,
							accountUserId: userId,
							externalId: `record-${index}`,
							userId: fixture.request.userId,
							providerId: fixture.request.providerId,
							entityId: EntityId.make(`entity-${index}`),
							entitySchemaSlug: fixture.request.entitySchemaSlug,
							entitySchemaPluginId: fixture.request.entitySchemaPluginId,
						}),
						trigger.request,
					);
				const priorities = session.run((db) =>
					db
						.select({ priority: tables.job.priority })
						.from(tables.job)
						.where(eq(tables.job.kind, EntityPopulationJob.name))
						.orderBy(asc(tables.job.createdAt)),
				);
				for (const index of [0, 1, 2]) {
					yield* request(index, "background", { level: "full" });
				}
				expect(yield* priorities).toEqual([{ priority: 2 }, { priority: 2 }, { priority: 2 }]);
				yield* request(1, "interactive", { level: "full" });
				yield* request(2, "interactive", { level: "full", attempt: "opened" });
				expect(yield* priorities).toEqual([{ priority: 2 }, { priority: 0 }, { priority: 0 }]);
			}),
		testTimeout,
	);
});

layer(triggerLayer("system"))((test) => {
	test.effect(
		"dispatches the requested level under the shared execution ID used by the request command",
		() =>
			Effect.gen(function* () {
				const fixture = yield* PopulationFixture;
				const trigger = yield* EntityPopulationTrigger;
				const accountUserId = userId;
				const executions: ReadonlyArray<PopulationExecution> = [
					{ level: "base" },
					{ level: "full" },
					{ level: "full", attempt: "manual-retry", retryOf: "failed-request" },
				];
				for (const [index, execution] of executions.entries()) {
					const request = yield* userPopulationRequest({
						execution,
						accountUserId,
						initiator: userId,
						externalId: `record-${index}`,
						userId: fixture.request.userId,
						providerId: fixture.request.providerId,
						entityId: EntityId.make(`entity-${index}`),
						entitySchemaSlug: fixture.request.entitySchemaSlug,
						entitySchemaPluginId: fixture.request.entitySchemaPluginId,
					});
					expect(yield* trigger.request(request)).toBe(true);
					const dispatched = (yield* fixture.executions)[index];
					const expectedId = entityPopulationExecutionId(
						EntityId.make(`entity-${index}`),
						accountUserId,
						execution,
					);
					expect(dispatched?.executionId).toBe(expectedId);
					expect(dispatched?.payload).toMatchObject({
						level: execution.level,
						mode: execution.retryOf ? "refresh" : "ensure",
						command: { itemIdentity: expectedId, causation: { executionId: expectedId } },
					});
				}
			}),
		testTimeout,
	);
});
