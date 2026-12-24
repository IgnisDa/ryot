import { expect } from "bun:test";

import { EnrichmentState } from "@ryot-io/contract/modules/entities/schemas";
import { definitionOwner } from "@ryot-io/contract/modules/plugins/references";
import type { SandboxProviderId } from "@ryot-io/contract/schema/brands";
import { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { column, defineRecipe, inArray, selectedField, selectedRows, table } from "@ryot-io/ryotql";
import { parameters } from "@ryot-io/ryotql/authoring";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer, Result, Schema } from "effect";

import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
	revisionScripts,
} from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import { entityEnrichmentRequest } from "#schema/tables/enrichment";
import { entity } from "#schema/tables/entities";
import { entityProviderAsset } from "#schema/tables/provider-assets";
import { entityTranslation } from "#schema/tables/translations";
import { makeAppConfigLayer } from "#testing/effect";

import { unavailableComputedQueriesLayer } from "./computed.test-support";
import { RyotQLService } from "./service";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");
const populatedAt = new Date("2026-10-26T00:00:00.000Z");
const canonicalProperties = { kind: "one", name: "Canonical property" };

const enrichmentEntityRecipe = (() => {
	const input = parameters({
		fields: {
			id: {
				type: "string",
				label: "Entity",
				description: "Entity ID",
				validation: { required: true },
			},
		},
	});
	const source = table("entity", "entity");
	return defineRecipe({
		parameters: input.schema,
		map: ({ entities }) => Result.succeed(entities.items),
		queries: {
			entities: selectedRows(source, {
				limit: 1,
				where: inArray(column(source, "id"), [input.value("id")]),
				selection: {
					id: selectedField(column(source, "id"), EntityId),
					name: selectedField(column(source, "name"), Schema.String),
					assetStatus: selectedField(column(source, "assetStatus"), EnrichmentState),
					populationStatus: selectedField(column(source, "populationStatus"), EnrichmentState),
					translationStatus: selectedField(column(source, "translationStatus"), EnrichmentState),
					properties: selectedField(
						column(source, "properties"),
						Schema.Record(Schema.String, JsonValue),
					),
					relatedPopulationStatus: selectedField(
						column(source, "relatedPopulationStatus"),
						EnrichmentState,
					),
				},
			}),
		},
	});
})();

class EnrichmentCatalogFixture extends Context.Service<
	EnrichmentCatalogFixture,
	{ readonly pluginId: string; readonly providerId: SandboxProviderId }
>()(
	"@ryot-io/kernel-backend/modules/ryotql/enrichment-status.integration.test/EnrichmentCatalogFixture",
) {}

const catalogLayer = Layer.unwrap(
	Effect.gen(function* () {
		const base = revisionPackage("enrichment-catalog", "one", "record");
		const enriched = {
			assetInputs: { record: [] },
			translationInputs: { record: ["name"] },
			providerOperations: ["details", "search", "related", "translate", "assets"],
			relatedInputs: {
				part: {
					properties: [],
					groups: [
						{
							direction: "incoming",
							synchronization: "authoritative",
							relationshipSchemaSlug: "record-to-part",
						},
					],
				},
			},
		} as const;
		const [providerDefinition] = base.manifest.providers;
		const [recordSchema] = base.manifest.entitySchemas;
		assert(providerDefinition && recordSchema);
		const manifest = {
			...base.manifest,
			scripts: base.manifest.scripts.map((script) =>
				script.kind === "provider" ? { ...script, ...enriched } : script,
			),
			providers: [
				{
					...providerDefinition,
					information: { ...providerDefinition.information, canonicalLanguage: "en" },
				},
			],
			entitySchemas: [
				recordSchema,
				{ ...recordSchema, slug: "part", name: { key: "test.part" } },
				{ ...recordSchema, slug: "note", name: { key: "test.note" } },
			],
			relationshipSchemas: [
				...base.manifest.relationshipSchemas,
				{
					slug: "record-to-part",
					name: { key: "test.parts" },
					targetEntitySchemaSlug: "part",
					propertiesSchema: { fields: {} },
					sourceEntitySchemaSlug: "record",
				},
			],
		};
		const installed = yield* installRevisionPackage({
			...base,
			manifest,
			scripts: revisionScripts(manifest, "one"),
		});
		const provider = yield* (yield* PluginRuntimeResolver).findProviderAvailableToUserByReference(
			owner,
			{ slug: "enrichment-catalog-provider", owner: definitionOwner(installed.pluginId) },
		);
		assert(provider);
		return RyotQLService.layer.pipe(
			Layer.provide(unavailableComputedQueriesLayer),
			Layer.merge(
				Layer.succeed(EnrichmentCatalogFixture, {
					providerId: provider.id,
					pluginId: installed.pluginId,
				}),
			),
		);
	}),
).pipe(Layer.provideMerge(revisionDatabaseLayer));

const seedEntity = Effect.fnUntraced(function* (
	id: string,
	overrides: Partial<typeof entity.$inferInsert> = {},
) {
	const fixture = yield* EnrichmentCatalogFixture;
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(entity)
			.values({
				id,
				populatedAt,
				externalId: id,
				name: "Canonical name",
				entitySchemaSlug: "record",
				providerId: fixture.providerId,
				properties: canonicalProperties,
				entitySchemaPluginId: fixture.pluginId,
				...overrides,
			}),
	);
	return EntityId.make(id);
});

const appendRequest = Effect.fnUntraced(function* (
	entityId: EntityId,
	id: string,
	patch: Partial<typeof entityEnrichmentRequest.$inferInsert> = {},
) {
	const fixture = yield* EnrichmentCatalogFixture;
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(entityEnrichmentRequest)
			.values({
				id,
				entityId,
				payload: {},
				level: "full",
				language: null,
				scopeUserId: null,
				state: "succeeded",
				externalId: entityId,
				requesterUserId: owner,
				operation: "population",
				pluginId: fixture.pluginId,
				entitySchemaSlug: "record",
				providerId: fixture.providerId,
				...patch,
			}),
	);
});

const readEntity = Effect.fnUntraced(function* (
	userId: UserId,
	entityId: EntityId,
	language: null | string = null,
) {
	const recipe = enrichmentEntityRecipe;
	const response = yield* (yield* RyotQLService).executeForUser(
		userId,
		language,
		"kernel",
		{ arguments: { id: entityId }, source: { kind: "inline", document: recipe.document } },
		"internal",
	);
	const [row] = Result.getOrThrow(recipe.decode(response));
	assert(row);
	return row;
});

layer(catalogLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"selects only the current actor's work and never lets newer system failures override it",
		() =>
			Effect.gen(function* () {
				const entityId = yield* seedEntity("actor");
				yield* appendRequest(entityId, "actor-owner");
				yield* appendRequest(entityId, "actor-system", { state: "failed", requesterUserId: null });
				const own = (yield* readEntity(owner, entityId)).populationStatus;
				expect(own).toEqual({ state: "succeeded", availability: "complete" });
				expect((yield* readEntity(recipient, entityId)).populationStatus).toEqual({
					state: "idle",
					availability: "complete",
				});
				yield* appendRequest(entityId, "actor-recipient", {
					state: "running",
					requesterUserId: recipient,
				});
				expect((yield* readEntity(recipient, entityId)).populationStatus).toEqual({
					state: "running",
					availability: "complete",
				});
				expect((yield* readEntity(owner, entityId)).populationStatus).toEqual(own);
			}),
		testTimeout,
	);

	test.effect(
		"reports work admitted for the entity's provider identity before it attached",
		() =>
			Effect.gen(function* () {
				const entityId = yield* seedEntity("unattached");
				yield* appendRequest(entityId, "unattached-import", { entityId: null, state: "failed" });
				expect((yield* readEntity(owner, entityId)).populationStatus).toEqual({
					state: "failed",
					availability: "complete",
				});
				yield* appendRequest(entityId, "other-scope", {
					entityId: null,
					state: "running",
					scopeUserId: owner,
				});
				expect((yield* readEntity(owner, entityId)).populationStatus).toEqual({
					state: "failed",
					availability: "complete",
				});
			}),
		testTimeout,
	);

	test.effect(
		"reports related data as unavailable for a child schema its provider does not populate",
		() =>
			Effect.gen(function* () {
				const part = yield* seedEntity("declared-part", { entitySchemaSlug: "part" });
				const note = yield* seedEntity("undeclared-note", {
					entitySchemaSlug: "note",
					relatedPopulatedAt: populatedAt,
				});
				expect((yield* readEntity(owner, part)).relatedPopulationStatus).toEqual({
					state: "idle",
					availability: "missing",
				});
				expect((yield* readEntity(owner, note)).relatedPopulationStatus).toEqual({
					state: "idle",
					availability: "none",
				});
			}),
		testTimeout,
	);

	test.effect(
		"invalidates translated fields and work on generation changes and honors current negative caches",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const entityId = yield* seedEntity("localized", { contentGeneration: 2 });
				yield* session.run((db) =>
					db
						.insert(entityTranslation)
						.values({
							entityId,
							populatedAt,
							language: "es",
							name: "Current name",
							sourceContentGeneration: 2,
							properties: { name: "Current property" },
						}),
				);
				yield* appendRequest(entityId, "current-translation", {
					level: null,
					language: "es",
					sourceGeneration: 2,
					operation: "translation",
				});
				yield* appendRequest(entityId, "system-translation-failed", {
					level: null,
					language: "es",
					state: "failed",
					sourceGeneration: 2,
					requesterUserId: null,
					operation: "translation",
				});
				const current = yield* readEntity(owner, entityId, "es");
				expect(current.name).toBe("Current name");
				expect(current.properties).toEqual({ kind: "one", name: "Current property" });
				expect(current.translationStatus).toEqual({ state: "succeeded", availability: "complete" });
				expect((yield* readEntity(recipient, entityId, "es")).translationStatus).toEqual({
					state: "idle",
					availability: "complete",
				});
				yield* session.run((db) =>
					db.update(entity).set({ contentGeneration: 3 }).where(eq(entity.id, entityId)),
				);
				const changed = yield* readEntity(owner, entityId, "es");
				expect(changed.name).toBe("Canonical name");
				expect(changed.properties).toEqual(canonicalProperties);
				expect(changed.translationStatus).toEqual({ state: "idle", availability: "missing" });
				yield* session.run((db) =>
					db
						.update(entityTranslation)
						.set({ name: null, properties: null, sourceContentGeneration: 3 })
						.where(eq(entityTranslation.entityId, entityId)),
				);
				yield* appendRequest(entityId, "negative-translation", {
					level: null,
					language: "es",
					sourceGeneration: 3,
					operation: "translation",
				});
				const negative = yield* readEntity(owner, entityId, "es");
				expect(negative.name).toBe("Canonical name");
				expect(negative.properties).toEqual(canonicalProperties);
				expect(negative.translationStatus).toEqual({ state: "succeeded", availability: "none" });
			}),
		testTimeout,
	);

	test.effect(
		"reports the full image set as held only for the details it was fetched for",
		() =>
			Effect.gen(function* () {
				const session = yield* DatabaseSession;
				const note = yield* seedEntity("artless-note", { entitySchemaSlug: "note" });
				expect((yield* readEntity(owner, note)).assetStatus).toEqual({
					state: "idle",
					availability: "none",
				});
				const entityId = yield* seedEntity("artwork");
				expect((yield* readEntity(owner, entityId)).assetStatus).toEqual({
					state: "idle",
					availability: "missing",
				});
				yield* session.run((db) =>
					db
						.insert(entityProviderAsset)
						.values({
							entityId,
							position: 0,
							published: true,
							purpose: "cover",
							sourceId: "cover",
							asset: {
								type: "remote",
								purpose: "cover",
								sourceId: "cover",
								url: "https://assets.example.test/cover.jpg",
							},
						}),
				);
				yield* appendRequest(entityId, "artwork-failed", {
					level: null,
					state: "failed",
					operation: "assets",
					sourceGeneration: 1,
				});
				expect((yield* readEntity(owner, entityId)).assetStatus).toEqual({
					state: "failed",
					availability: "partial",
				});
				yield* session.run((db) =>
					db.update(entity).set({ completeAssetGeneration: 1 }).where(eq(entity.id, entityId)),
				);
				expect((yield* readEntity(owner, entityId)).assetStatus.availability).toBe("complete");
				yield* session.run((db) =>
					db.update(entity).set({ assetGeneration: 2 }).where(eq(entity.id, entityId)),
				);
				expect((yield* readEntity(owner, entityId)).assetStatus).toEqual({
					state: "idle",
					availability: "partial",
				});
			}),
		testTimeout,
	);
});
