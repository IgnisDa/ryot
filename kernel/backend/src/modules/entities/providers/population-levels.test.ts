import { expect } from "bun:test";

import { SandboxRunError } from "@ryot-app/contract/errors";
import { definitionOwner } from "@ryot-app/contract/modules/plugins/references";
import {
	AutomationExecutionId,
	EntitySchemaSlug,
	PluginId,
} from "@ryot-app/contract/schema/brands";
import { testPluginPackageId } from "@ryot-app/contract/testing";
import { assert } from "@ryot-app/testing/assert";
import { assertExitFails } from "@ryot-app/testing/effect-assertions";
import { arrayContaining, objectContaining } from "@ryot-app/testing/matchers";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq } from "drizzle-orm";
import { DateTime, Effect, Exit, Layer, Schema } from "effect";

import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	installRevisionPackage,
	revisionPackage,
} from "#modules/plugins/packages/revision.test-support";
import {
	relationshipChangeSetsLayer,
	userId as owner,
} from "#modules/relationships/lifecycle.test-support";
import { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { DatabaseSession } from "#platform/db/session";
import * as tables from "#schema/tables/combined";

import type { DomainLifecycleCommand } from "../write-context";
import { EntityImportWorkflowOperations } from "./operations-workflow";
import { runPopulationAttempt } from "./population-job";
import type { PopulationLevel } from "./schemas";

const bottle = EntitySchemaSlug.make("bottle");
const titleProperties = {
	fields: { title: { type: "string", description: "Title", label: { key: "test.title" } } },
} as const;

const levelsPackage = () => {
	const source = revisionPackage("levels", "one", bottle, testPluginPackageId());
	return {
		...source,
		manifest: {
			...source.manifest,
			entitySchemas: ["bottle", "part"].map((slug) => ({
				slug,
				icon: "box",
				eventSchemas: [],
				name: { key: `test.${slug}` },
				propertiesSchema: titleProperties,
			})),
			relationshipSchemas: [
				{
					slug: "bottle-part",
					name: { key: "test.parts" },
					targetEntitySchemaSlug: "part",
					sourceEntitySchemaSlug: "bottle",
					propertiesSchema: { fields: {} },
				},
				{
					slug: "part-part",
					name: { key: "test.subparts" },
					targetEntitySchemaSlug: "part",
					sourceEntitySchemaSlug: "part",
					propertiesSchema: { fields: {} },
				},
				{
					slug: "credits",
					name: { key: "test.credits" },
					sourceEntitySchemaSlug: "bottle",
					targetEntitySchemaSlug: "bottle",
					propertiesSchema: { fields: {} },
				},
			],
		},
	};
};

const details = (input: {
	readonly title: string;
	readonly partTitle: string;
	readonly relationshipSchemaSlug?: string;
}) => ({
	name: "Bottle",
	properties: { title: input.title },
	expectedChildEntitySchemaSlug: "part",
	childEntities: [
		{
			name: "Part",
			externalId: "part",
			entitySchemaSlug: "part",
			properties: { title: input.partTitle },
		},
	],
	relatedEntityGroups: [
		{
			direction: "outgoing",
			coverage: { status: "complete" },
			synchronization: "authoritative",
			relationshipSchemaSlug: input.relationshipSchemaSlug ?? "credits",
			entities: [
				{
					name: "Related",
					externalId: "related",
					providerSlug: "levels-provider",
					properties: { title: "Related" },
				},
			],
		},
	],
});

const setup = Effect.gen(function* () {
	const installed = yield* installRevisionPackage(levelsPackage(), owner);
	const runtime = yield* PluginRuntimeResolver;
	const provider = yield* runtime.findProviderAvailableToUserByReference(owner, {
		slug: "levels-provider",
		owner: definitionOwner(installed.pluginId),
	});
	assert(provider);
	const script = yield* runtime.resolveUserDetailsScript(owner, provider.id);
	const subject = { userId: owner, type: "user" as const };
	const pin = yield* (yield* SandboxRepository.make).getScriptPin(script.id, undefined, subject);
	assert(pin?.pluginRevision);
	const principal = yield* Schema.decodeEffect(ScriptExecutionPrincipal)({ ...pin, subject });
	const session = yield* DatabaseSession;

	const command = (
		executionId: string,
		occurredAt: DomainLifecycleCommand["occurredAt"],
	): DomainLifecycleCommand => ({
		...rootLifecycleCommand({
			occurredAt,
			source: "api",
			lane: "interactive",
			itemIdentity: executionId,
			accountUserId: subject.userId,
			initiator: { id: owner, kind: "user" },
			executionId: AutomationExecutionId.make(executionId),
		}),
		writeContext: principal,
	});

	const populate = (input: {
		readonly executionId: string;
		readonly level: PopulationLevel;
		readonly mode?: "ensure" | "refresh";
		readonly details: Effect.Effect<unknown>;
		readonly occurredAt?: DomainLifecycleCommand["occurredAt"];
	}) => {
		return runPopulationAttempt(
			{
				requestAttempt: 1,
				level: input.level,
				externalId: "root",
				providerId: provider.id,
				entitySchemaSlug: bottle,
				requestId: input.executionId,
				mode: input.mode ?? "ensure",
				executionId: input.executionId,
				pluginId: PluginId.make(installed.pluginId),
				entityScope: { type: "user", userId: owner },
				command: command(input.executionId, input.occurredAt ?? "2026-10-23T00:00:00.000Z"),
			},
			input.executionId,
		).pipe(
			Effect.provideService(EntityImportWorkflowOperations, {
				saveAssets: () => Effect.void,
				processRelatedPage: () => Effect.die("unused"),
				completeProviderEntityImport: () => Effect.void,
				resolveRelatedInputs: () => Effect.die("unused"),
				processProviderResolve: () => Effect.die("unused"),
				preRegisterProviderImport: () => Effect.die("unused"),
				processSandbox: () =>
					Effect.map(input.details, (value) => ({
						value,
						logs: [],
						error: null,
						status: "completed" as const,
					})),
			}),
		);
	};

	const entity = (externalId: string) =>
		session
			.run((db) =>
				db
					.select()
					.from(tables.entity)
					.where(
						and(
							eq(tables.entity.userId, owner),
							eq(tables.entity.externalId, externalId),
							eq(tables.entity.entitySchemaPluginId, installed.pluginId),
						),
					),
			)
			.pipe(Effect.map(([row]) => row ?? null));

	const relationships = (slug: string) =>
		session.run((db) =>
			db
				.select()
				.from(tables.relationship)
				.where(
					and(
						eq(tables.relationship.userId, owner),
						eq(tables.relationship.relationshipSchemaSlug, slug),
						eq(tables.relationship.relationshipSchemaPluginId, installed.pluginId),
					),
				),
		);

	const seedUnpopulated = session.run((db) =>
		db
			.insert(tables.entity)
			.values({
				userId: owner,
				name: "Bottle",
				externalId: "root",
				providerId: provider.id,
				entitySchemaSlug: bottle,
				entitySchemaPluginId: installed.pluginId,
			}),
	);

	return { entity, populate, relationships, seedUnpopulated };
});

const given = (value: unknown) => Effect.succeed(value);

const populationDatabaseLayer = (ownsPopulation = true) =>
	Layer.merge(
		relationshipChangeSetsLayer(),
		Layer.mock(EnrichmentRequests)({
			attachEntity: () => Effect.void,
			recordBaseCheck: () => Effect.void,
			requesterIds: () => Effect.succeed([]),
			ownsPopulation: () => Effect.succeed(ownsPopulation),
		}),
	);

layer(populationDatabaseLayer())((test) => {
	test.effect(
		"keeps mixed-case provider siblings attached to their own subtrees and adds new children",
		() =>
			Effect.gen(function* () {
				const { entity, populate, relationships } = yield* setup;
				const tree = {
					name: "Bottle",
					properties: { title: "Tree" },
					expectedChildEntitySchemaSlug: "part",
					childEntities: ["zeta", "Alpha", "alpha"].map((externalId) => ({
						externalId,
						name: externalId,
						entitySchemaSlug: "part",
						properties: { title: externalId },
						childEntities: [
							{
								entitySchemaSlug: "part",
								name: `${externalId} leaf`,
								externalId: `${externalId}-leaf`,
								properties: { title: `${externalId} leaf` },
							},
						],
					})),
				};
				yield* populate({ level: "base", details: given(tree), executionId: "tree-base" });
				const children = yield* Effect.forEach(tree.childEntities, (child) =>
					entity(child.externalId),
				);
				const leaves = yield* Effect.forEach(tree.childEntities, (child) =>
					entity(`${child.externalId}-leaf`),
				);
				const expectedEdges = children.map((child, index) => {
					const leaf = leaves[index];
					assert(child?.populatedAt && leaf?.populatedAt);
					expect(child.relatedPopulatedAt).toBeNull();
					expect(leaf.relatedPopulatedAt).toBeNull();
					return { targetEntityId: leaf.id, sourceEntityId: child.id };
				});
				expect(yield* relationships("part-part")).toEqual<unknown>(
					arrayContaining(expectedEdges.map((edge): unknown => objectContaining(edge))),
				);
				expect(yield* relationships("part-part")).toHaveLength(3);

				yield* populate({
					level: "full",
					mode: "refresh",
					executionId: "tree-refresh",
					details: given({
						...tree,
						childEntities: [
							...tree.childEntities.toReversed(),
							{
								name: "New",
								externalId: "new",
								entitySchemaSlug: "part",
								properties: { title: "New" },
							},
						],
					}),
				});
				const fresh = yield* entity("new");
				assert(fresh?.populatedAt);
				expect(fresh.relatedPopulatedAt).toBeNull();
				expect(yield* relationships("part-part")).toEqual<unknown>(
					arrayContaining(expectedEdges.map((edge): unknown => objectContaining(edge))),
				);
				expect(yield* relationships("part-part")).toHaveLength(3);
				for (const child of children) {
					assert(child?.externalId);
					const refreshed = yield* entity(child.externalId);
					expect(refreshed?.id).toBe(child.id);
				}
			}),
		testTimeout,
	);
});

layer(populationDatabaseLayer())((test) => {
	test.effect(
		"imports at base, then upgrades at full without clearing populated_at or refreshing children",
		() =>
			Effect.gen(function* () {
				const { entity, populate, relationships } = yield* setup;
				yield* populate({
					level: "base",
					executionId: "levels-base",
					details: given(details({ title: "Base", partTitle: "Base part" })),
				});
				const base = yield* entity("root");
				const basePart = yield* entity("part");
				assert(base?.populatedAt && basePart?.populatedAt);
				expect(base.relatedPopulatedAt).toBeNull();
				expect(basePart.relatedPopulatedAt).toBeNull();
				expect(yield* relationships("credits")).toEqual([]);
				expect(yield* relationships("bottle-part")).toHaveLength(1);

				yield* populate({
					level: "base",
					executionId: "levels-base-again",
					details: Effect.die("a populated base entity must not run again"),
				});

				const populatedDuringUpgrade: Array<Date | null> = [];
				const upgradeAt = "2026-10-23T01:00:00.000Z";
				const upgraded = yield* populate({
					level: "full",
					occurredAt: upgradeAt,
					executionId: "levels-full",
					details: entity("root").pipe(
						Effect.orDie,
						Effect.tap((row) =>
							Effect.sync(() => populatedDuringUpgrade.push(row?.populatedAt ?? null)),
						),
						Effect.as(details({ title: "Full", partTitle: "Changed part" })),
					),
				});

				const full = yield* entity("root");
				assert(full);
				expect(populatedDuringUpgrade).toEqual([base.populatedAt]);
				expect(upgraded.populatedAt).toBe(base.populatedAt.toISOString());
				expect(full.populatedAt).toEqual(base.populatedAt);
				expect(full.relatedPopulatedAt).toEqual(DateTime.toDateUtc(DateTime.makeUnsafe(upgradeAt)));
				expect(full.properties).toEqual({ title: "Full" });
				expect((yield* entity("part"))?.properties).toEqual({ title: "Base part" });
				expect(yield* relationships("credits")).toHaveLength(1);

				yield* populate({
					level: "full",
					executionId: "levels-full-again",
					details: Effect.die("a fully populated entity must not run again"),
				});
				const refreshAt = "2026-10-23T02:00:00.000Z";
				yield* populate({
					level: "full",
					mode: "refresh",
					occurredAt: refreshAt,
					executionId: "levels-refresh",
					details: given(details({ title: "Refreshed", partTitle: "Refreshed part" })),
				});
				const refreshed = yield* entity("root");
				expect(refreshed?.populatedAt).toEqual(DateTime.toDateUtc(DateTime.makeUnsafe(refreshAt)));
				expect(refreshed?.relatedPopulatedAt).toEqual(
					DateTime.toDateUtc(DateTime.makeUnsafe(refreshAt)),
				);
				expect((yield* entity("part"))?.properties).toEqual({ title: "Refreshed part" });
			}),
		testTimeout,
	);
});

layer(populationDatabaseLayer())((test) => {
	test.effect(
		"keeps a base stamp committed after a successful full run read its target unpopulated",
		() =>
			Effect.gen(function* () {
				const { entity, populate, seedUnpopulated } = yield* setup;
				yield* seedUnpopulated;
				const baseAt = "2026-10-23T01:00:00.000Z";
				const fullAt = "2026-10-23T02:00:00.000Z";
				const overlappingBase = populate({
					level: "base",
					occurredAt: baseAt,
					executionId: "successful-overlap-base",
					details: given(details({ title: "Base", partTitle: "Base part" })),
				});
				const context = yield* Effect.context<Effect.Services<typeof overlappingBase>>();
				const full = yield* populate({
					level: "full",
					occurredAt: fullAt,
					executionId: "successful-overlap-full",
					details: overlappingBase.pipe(
						Effect.provide(context),
						Effect.orDie,
						Effect.as(details({ title: "Full", partTitle: "Changed part" })),
					),
				});
				expect(full.populatedAt).toBe(baseAt);
				const stored = yield* entity("root");
				expect(stored?.populatedAt).toEqual(DateTime.toDateUtc(DateTime.makeUnsafe(baseAt)));
				expect(stored?.relatedPopulatedAt).toEqual(DateTime.toDateUtc(DateTime.makeUnsafe(fullAt)));
				expect((yield* entity("part"))?.properties).toEqual({ title: "Base part" });
			}),
		testTimeout,
	);
});

layer(populationDatabaseLayer(false))((test) => {
	test.effect(
		"writes nothing for a request that no longer owns its population",
		() =>
			Effect.gen(function* () {
				const { entity, populate, relationships, seedUnpopulated } = yield* setup;
				yield* seedUnpopulated;
				const exit = yield* Effect.exit(
					populate({
						level: "full",
						mode: "refresh",
						executionId: "released-full",
						details: given(details({ title: "Full", partTitle: "Part" })),
					}),
				);
				assertExitFails(
					exit,
					new SandboxRunError({
						kind: "invalid-input",
						message: "Provider population no longer owns its writes",
					}),
				);
				expect(yield* entity("root")).toMatchObject({
					name: "Bottle",
					populatedAt: null,
					relatedPopulatedAt: null,
				});
				expect({
					part: yield* entity("part"),
					related: yield* entity("related"),
					credits: yield* relationships("credits"),
					parts: yield* relationships("bottle-part"),
				}).toEqual({ parts: [], part: null, credits: [], related: null });
			}),
		testTimeout,
	);
});

layer(populationDatabaseLayer())((test) => {
	test.effect(
		"keeps populated_at when a full upgrade fails after its root upsert",
		() =>
			Effect.gen(function* () {
				const { entity, populate, relationships } = yield* setup;
				yield* populate({
					level: "base",
					executionId: "levels-base",
					details: given(details({ title: "Base", partTitle: "Base part" })),
				});
				const base = yield* entity("root");
				assert(base?.populatedAt);

				const exit = yield* Effect.exit(
					populate({
						level: "full",
						executionId: "levels-failing-full",
						details: given(
							details({ title: "Full", partTitle: "Part", relationshipSchemaSlug: "missing" }),
						),
					}),
				);

				expect(Exit.isFailure(exit)).toBe(true);

				expect(yield* entity("root")).toMatchObject({
					relatedPopulatedAt: null,
					populatedAt: base.populatedAt,
				});
				expect(yield* relationships("credits")).toEqual([]);
			}),
		testTimeout,
	);
});

layer(populationDatabaseLayer())((test) => {
	test.effect(
		"keeps an overlapping base stamp through full runs that read the entity unpopulated and then fail",
		() =>
			Effect.gen(function* () {
				const { entity, populate, seedUnpopulated } = yield* setup;
				yield* seedUnpopulated;
				const populatedAt = entity("root").pipe(
					Effect.orDie,
					Effect.map((row) => row?.populatedAt ?? null),
				);
				const overlappingBase = populate({
					level: "base",
					executionId: "levels-overlap-base",
					details: given(details({ title: "Base", partTitle: "Base part" })),
				});
				const context = yield* Effect.context<Effect.Services<typeof overlappingBase>>();
				const observed: Array<Date | null> = [];
				const observe = Effect.flatMap(populatedAt, (value) =>
					Effect.sync(() => observed.push(value)),
				);
				const invalidFull = populate({
					level: "full",
					executionId: "levels-overlap-invalid-full",
					details: overlappingBase.pipe(
						Effect.provide(context),
						Effect.orDie,
						Effect.andThen(observe),
						Effect.as({ properties: {} }),
					),
				});

				const exit = yield* Effect.exit(
					populate({
						level: "full",
						executionId: "levels-overlap-full",
						details: Effect.exit(invalidFull.pipe(Effect.provide(context))).pipe(
							Effect.tap((invalidExit) =>
								Effect.sync(() => expect(Exit.isFailure(invalidExit)).toBe(true)),
							),
							Effect.andThen(observe),
							Effect.as(
								details({ title: "Full", partTitle: "Part", relationshipSchemaSlug: "missing" }),
							),
						),
					}),
				);

				expect(Exit.isFailure(exit)).toBe(true);
				yield* observe;
				expect(observed).toHaveLength(3);
				expect(observed.every((value) => value !== null)).toBe(true);
				expect(yield* entity("root")).toMatchObject({ relatedPopulatedAt: null });
			}),
		testTimeout,
	);
});
