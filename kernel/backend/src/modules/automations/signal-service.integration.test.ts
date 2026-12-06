import { describe, expect } from "bun:test";

import { DbError } from "@ryot-app/contract/errors";
import type { PluginSignalAudiencePolicy } from "@ryot-app/contract/modules/plugins/manifest";
import { definitionOwner } from "@ryot-app/contract/modules/plugins/references";
import {
	AutomationExecutionId,
	EntityId,
	SignalSchemaSlug,
	UserId,
} from "@ryot-app/contract/schema/brands";
import { assertExitFails } from "@ryot-app/testing/effect-assertions";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { compareCodeUnits } from "@ryot-app/ts-utils/order";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { DateTime, Effect, Layer } from "effect";

import { ManagedAssetReferenceRejected } from "#lib/domain/managed-asset-writes";
import {
	insertManagedAsset,
	managedAssetProperty,
} from "#lib/domain/managed-asset-writes.test-support";
import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { LifecyclePlanner } from "#modules/automations/lifecycle/planning";
import { EntitiesRepository } from "#modules/entities/repository";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { DatabaseSession } from "#platform/db/session";
import { WriteTransaction } from "#platform/db/write-transaction";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { LifecyclePlannerServiceLive } from "./layer";
import { noLifecycleWorkLayer, withLifecycleBatchPlanning } from "./lifecycle.test-support";
import { type EmitSignalInput, SignalEmissionService } from "./signal-service";
import { AutomationTriggerRepository } from "./trigger-repository";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");
const subjectEntityId = EntityId.make("subject");
const command = (itemIdentity = "signal") => ({
	...rootLifecycleCommand({
		itemIdentity,
		source: "api",
		lane: "interactive",
		accountUserId: owner,
		occurredAt: "2026-09-15T00:00:00.000Z",
		initiator: { id: owner, kind: "user" },
		executionId: AutomationExecutionId.make("emit"),
	}),
	writeContext: null,
});
const input = (pluginId: string) =>
	({
		subjectEntityId,
		command: command(),
		properties: { value: "first" },
		principal: { kind: "user", userId: owner },
		reference: { owner: definitionOwner(pluginId), slug: SignalSchemaSlug.make("fixture.signal") },
	}) as const;
const privateSignalPackage = (slug: string) => {
	const value = revisionPackage(slug);
	return {
		...value,
		manifest: {
			...value.manifest,
			relationshipSchemas: value.manifest.relationshipSchemas.map((schema) =>
				Object.assign({}, schema, { slug: "shared-link" }),
			),
			hooks: value.manifest.hooks.map((hook) =>
				Object.assign({}, hook, {
					targets: hook.targets.map((target) =>
						target.resource === "signal"
							? { ...target, signalSchemaSlug: "shared.signal" }
							: target,
					),
				}),
			),
			signalSchemas: value.manifest.signalSchemas.map((schema) =>
				Object.assign({}, schema, {
					slug: "shared.signal",
					audiencePolicy: {
						kind: "related_users" as const,
						subjectSide: "source" as const,
						relationshipSchemaSlug: "shared-link",
					},
					propertiesSchema: {
						fields: {
							value: {
								type: "string" as const,
								description: "Signal value",
								label: { key: "test.value" },
							},
						},
					},
				}),
			),
		},
	};
};

const setup = (
	audiencePolicy: PluginSignalAudiencePolicy = {
		kind: "related_users",
		subjectSide: "source",
		relationshipSchemaSlug: "fixture-link",
	},
) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		return yield* session.run((db) =>
			Effect.gen(function* () {
				const value = revisionPackage();
				const installed = yield* installRevisionPackage({
					...value,
					manifest: {
						...value.manifest,
						signalSchemas: value.manifest.signalSchemas.map((schema) =>
							Object.assign(schema, {
								audiencePolicy,
								propertiesSchema: {
									fields: {
										image: managedAssetProperty,
										value: {
											type: "string" as const,
											description: "Signal value",
											label: { key: "test.value" },
										},
									},
								},
							}),
						),
					},
				});
				yield* (yield* PluginInstallationRepository).create({
					config: {},
					sortOrder: 0,
					health: "ready",
					isHidden: false,
					userId: recipient,
					pluginId: installed.pluginId,
				});
				yield* db
					.insert(tables.entity)
					.values({
						name: "Subject",
						id: subjectEntityId,
						entitySchemaSlug: "fixture-entity",
						entitySchemaPluginId: installed.pluginId,
					});
				yield* db
					.insert(tables.relationship)
					.values(
						[owner, recipient].map((userId) => ({
							userId,
							sourceEntityId: subjectEntityId,
							targetEntityId: subjectEntityId,
							relationshipSchemaSlug: "fixture-link",
							relationshipSchemaPluginId: installed.pluginId,
						})),
					);
				yield* db
					.insert(tables.notificationSubscription)
					.values(
						[owner, recipient].map((userId) => ({
							userId,
							signalSchemaSlug: "fixture.signal",
							signalSchemaPluginId: installed.pluginId,
						})),
					);
				return installed.pluginId;
			}),
		);
	});

const dependencies = Layer.mergeAll(
	EntitiesRepository.layer,
	RelationshipsRepository.layer,
	AutomationTriggerRepository.layer,
);
const plannerLayer = LifecyclePlannerServiceLive.pipe(
	Layer.provide(noLifecycleWorkLayer),
	Layer.provide(makeAppConfigLayer()),
);
const planningFailure = new DbError({ message: "fail after planned writes" });
const failingPlannerLayer = Layer.effect(
	LifecyclePlanner,
	Effect.gen(function* () {
		const planner = yield* LifecyclePlanner;
		return withLifecycleBatchPlanning({
			plan: (request: Parameters<typeof planner.plan>[0]) =>
				planner.plan(request).pipe(Effect.andThen(Effect.fail(planningFailure))),
		});
	}),
).pipe(Layer.provide(plannerLayer));

const signalLayer = (planner: typeof plannerLayer = plannerLayer) =>
	SignalEmissionService.layer.pipe(
		Layer.provideMerge(Layer.mergeAll(dependencies, planner)),
		Layer.provideMerge(revisionDatabaseLayer),
	);

const planSignal = (emission: EmitSignalInput) =>
	Effect.gen(function* () {
		const service = yield* SignalEmissionService;
		return yield* (yield* DatabaseSession).transaction(
			Effect.suspend(() => service.planSignal(emission, new WriteTransaction())),
		);
	});

describe("Signal emission PostgreSQL", () => {
	layer(signalLayer())((test) => {
		test.effect(
			"keeps original recipients and pinned runs after audience changes, and rejects payload reuse",
			() =>
				Effect.gen(function* () {
					const pluginId = yield* setup();
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							const first = yield* planSignal(input(pluginId));
							expect(first.wasCreated).toBe(true);
							expect(
								(yield* db.select().from(tables.scriptRun))
									.map((run) => run.executionUserId)
									.sort((left, right) => compareCodeUnits(left ?? "", right ?? "")),
							).toEqual([owner, recipient]);
							yield* db.delete(tables.relationship);
							yield* db.update(tables.notificationSubscription).set({ isActive: false });
							yield* db
								.update(tables.user)
								.set({ disabledAt: DateTime.toDate(yield* DateTime.now) })
								.where(eq(tables.user.id, recipient));
							const second = yield* planSignal(input(pluginId));
							expect(second.wasCreated).toBe(false);
							expect(second.trigger.id).toBe(first.trigger.id);
							expect(second.runs.map(({ id }) => id)).toEqual(first.runs.map(({ id }) => id));
							expect(
								(yield* db.select().from(tables.automationTriggerRecipient))
									.map((row) => row.userId)
									.sort(),
							).toEqual([owner, recipient]);
							expect(yield* db.select().from(tables.scriptRun)).toHaveLength(2);
							assertExitFails(
								yield* planSignal({ ...input(pluginId), properties: { value: "different" } }).pipe(
									Effect.exit,
								),
								new DbError({
									message: `Automation trigger identity conflict: ${first.trigger.id}`,
								}),
							);
						}),
					);
				}),
			testTimeout,
		);
	});
	layer(signalLayer())((test) => {
		test.effect(
			"excludes disabled actors and recipients from new plans",
			() =>
				Effect.gen(function* () {
					const pluginId = yield* setup();
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							yield* db
								.update(tables.user)
								.set({ disabledAt: DateTime.toDate(yield* DateTime.now) });
							const result = yield* planSignal(input(pluginId));
							expect(result.wasCreated).toBe(true);
							expect(yield* db.select().from(tables.automationTrigger)).toHaveLength(1);
							expect(yield* db.select().from(tables.automationTriggerRecipient)).toEqual([]);
							expect(yield* db.select().from(tables.scriptRun)).toEqual([]);
						}),
					);
				}),
			testTimeout,
		);
	});
	layer(signalLayer())((test) => {
		test.effect(
			"does not resolve a same-slug private signal through the recipient's plugin",
			() =>
				Effect.gen(function* () {
					const actorPlugin = yield* installRevisionPackage(
						privateSignalPackage("private-a"),
						owner,
					);
					const recipientPlugin = yield* installRevisionPackage(
						privateSignalPackage("private-b"),
						recipient,
					);
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							yield* db
								.insert(tables.entity)
								.values({
									name: "Subject",
									id: subjectEntityId,
									entitySchemaSlug: "private-a-entity",
									entitySchemaPluginId: actorPlugin.pluginId,
								});
							yield* db
								.insert(tables.relationship)
								.values(
									[owner, recipient].map((userId) => ({
										userId,
										sourceEntityId: subjectEntityId,
										targetEntityId: subjectEntityId,
										relationshipSchemaSlug: "shared-link",
										relationshipSchemaPluginId: actorPlugin.pluginId,
									})),
								);
							yield* db.insert(tables.notificationSubscription).values([
								{
									userId: owner,
									signalSchemaSlug: "shared.signal",
									signalSchemaPluginId: actorPlugin.pluginId,
								},
								{
									userId: recipient,
									signalSchemaSlug: "shared.signal",
									signalSchemaPluginId: recipientPlugin.pluginId,
								},
							]);

							const result = yield* planSignal({
								...input(actorPlugin.pluginId),
								command: command("private-signal"),
								reference: {
									owner: definitionOwner(actorPlugin.pluginId),
									slug: SignalSchemaSlug.make("shared.signal"),
								},
							});
							expect(result.wasCreated).toBe(true);
							expect(yield* db.select().from(tables.scriptRun)).toMatchObject([
								{ executionUserId: owner, pluginId: actorPlugin.pluginId },
							]);
							expect(
								(yield* db.select().from(tables.automationTriggerRecipient))
									.map(({ userId }) => userId)
									.sort(),
							).toEqual([owner, recipient]);
							const [trigger] = yield* db.select().from(tables.automationTrigger);
							expect(trigger?.payload).toMatchObject({
								signalSchemaSlug: "shared.signal",
								signalSchemaPluginId: actorPlugin.pluginId,
							});
						}),
					);
				}),
			testTimeout,
		);
	});
	layer(signalLayer(failingPlannerLayer))((test) => {
		test.effect(
			"rolls back trigger, recipients and runs when planning fails",
			() =>
				Effect.gen(function* () {
					const pluginId = yield* setup();
					yield* (yield* DatabaseSession).run((db) =>
						Effect.gen(function* () {
							assertExitFails(
								yield* planSignal(input(pluginId)).pipe(Effect.exit),
								planningFailure,
							);
							expect(yield* db.select().from(tables.automationTrigger)).toEqual([]);
							expect(yield* db.select().from(tables.automationTriggerRecipient)).toEqual([]);
							expect(yield* db.select().from(tables.scriptRun)).toEqual([]);
						}),
					);
				}),
			testTimeout,
		);
	});
	layer(signalLayer())((test) => {
		test.effect(
			"rejects a signal that references another user's managed asset",
			() =>
				Effect.gen(function* () {
					const pluginId = yield* setup();
					const foreign = yield* insertManagedAsset(UserId.make("signal-asset-foreign"));
					assertExitFails(
						yield* planSignal({
							...input(pluginId),
							properties: { value: "first", image: foreign },
						}).pipe(Effect.exit),
						new ManagedAssetReferenceRejected(),
					);
					expect(
						yield* (yield* DatabaseSession).run((db) => db.select().from(tables.automationTrigger)),
					).toEqual([]);
				}),
			testTimeout,
		);
	});
	layer(signalLayer())((test) => {
		test.effect(
			"rejects a system signal that references a user's own managed asset",
			() =>
				Effect.gen(function* () {
					const pluginId = yield* setup();
					const own = yield* insertManagedAsset(owner);
					assertExitFails(
						yield* planSignal({
							...input(pluginId),
							principal: { kind: "system" },
							command: command("system-signal"),
							properties: { image: own, value: "first" },
						}).pipe(Effect.exit),
						new ManagedAssetReferenceRejected(),
					);
				}),
			testTimeout,
		);
	});
});
