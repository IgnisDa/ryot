import { expect } from "bun:test";

import { EntitySchemaSlug, PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { unavailableComputedQueriesLayer } from "@ryot-io/kernel-backend/modules/ryotql/computed.test-support";
import { RyotQLService } from "@ryot-io/kernel-backend/modules/ryotql/service";
import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import * as tables from "@ryot-io/kernel-backend/schema/tables/combined";
import { makeAppConfigLayer } from "@ryot-io/kernel-backend/testing/effect";
import { isolatedDatabaseLayer } from "@ryot-io/kernel-backend/testing/isolated-database";
import { seedPluginRevision } from "@ryot-io/kernel-backend/testing/plugin-revision";
import { readAllPages } from "@ryot-io/plugin-kit/ryotql";
import { entityPickerMaterializedRecipe } from "@ryot-io/ryotql-recipes/entity-picker";
import { providerEntityLinksRecipe } from "@ryot-io/ryotql-recipes/provider-entity-links";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Result } from "effect";

const plugins = ["plugin", "other"];
const seed = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		db
			.insert(tables.user)
			.values({ id: "owner", name: "Owner", email: "provider-lookup@test.local" }),
	);
	for (const id of plugins) {
		yield* seedPluginRevision({
			pluginId: id,
			userIds: ["owner"],
			revisionId: `${id}-revision`,
			packageId: PluginPackageId.make(`example/${id}`),
		});
	}
	yield* session.run((db) =>
		Effect.gen(function* () {
			yield* db
				.insert(tables.sandboxProvider)
				.values(
					["provider", "elsewhere"].map((id) => ({
						id,
						slug: id,
						pluginId: "plugin",
						rootEntitySchemaSlug: "item",
						information: { source: "fixture" },
						name: { namespace: "plugin", key: "test.provider" },
					})),
				);
			yield* db
				.insert(tables.entity)
				.values(
					[
						{
							id: "library",
							name: "Library",
							entitySchemaSlug: "library",
							entitySchemaPluginId: "plugin",
						},
						...Array.from({ length: 207 }, (_, index) => ({
							name: "Item",
							providerId: "provider",
							entitySchemaSlug: "item",
							entitySchemaPluginId: "plugin",
							externalId: `ext-${index % 205}`,
							userId: index < 205 ? "owner" : null,
							id: `item-${String(index).padStart(3, "0")}`,
						})),
						{
							name: "Foreign",
							id: "foreign-provider",
							providerId: "elsewhere",
							entitySchemaSlug: "item",
							entitySchemaPluginId: "plugin",
							externalId: "excluded-provider",
						},
						{
							name: "Foreign",
							id: "foreign-owner",
							providerId: "provider",
							entitySchemaSlug: "item",
							externalId: "excluded-owner",
							entitySchemaPluginId: "other",
						},
						{
							name: "Foreign",
							id: "foreign-schema",
							providerId: "provider",
							entitySchemaSlug: "other",
							externalId: "excluded-schema",
							entitySchemaPluginId: "plugin",
						},
					].map((entity) => Object.assign({ userId: "owner" }, entity)),
				);
			yield* db
				.insert(tables.relationship)
				.values(
					Array.from({ length: 207 }, (_, index) => ({
						id: `r${index}`,
						userId: "owner",
						targetEntityId: "library",
						relationshipSchemaSlug: "member",
						relationshipSchemaPluginId: "plugin",
						sourceEntityId: `item-${String(index).padStart(3, "0")}`,
					})),
				);
		}),
	);
});
const database = Layer.merge(
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	Layer.effectDiscard(seed),
).pipe(
	Layer.provideMerge(isolatedDatabaseLayer("provider_lookups")),
	Layer.provide(makeAppConfigLayer()),
);
layer(database)((test) => {
	test.effect(
		"executes bounded provider recipes with complete selections and exact ownership",
		() =>
			Effect.gen(function* () {
				const service = yield* RyotQLService;
				const externalIds = [
					...Array.from({ length: 205 }, (_, index) => `ext-${index}`),
					"ext-0",
					"missing",
					"excluded-provider",
					"excluded-owner",
					"excluded-schema",
				];
				const reference = { kind: "local", pluginId: PluginId.make("plugin") } as const;
				const linksRecipe = providerEntityLinksRecipe({
					reference,
					relationshipSlug: "member",
					librarySchemaSlug: "library",
					entitySchemaSlug: EntitySchemaSlug.make("item"),
				});
				const materializedRecipe = entityPickerMaterializedRecipe({
					schema: {
						slug: EntitySchemaSlug.make("item"),
						owner: { kind: "plugin", pluginId: PluginId.make("plugin") },
					},
				});
				const args = { externalIds, providerId: "provider" };
				const { items: links } = yield* readAllPages((after) =>
					service
						.executeForUser(
							"owner",
							null,
							"plugin",
							{
								arguments: args,
								pages: { links: { after } },
								source: { kind: "inline", document: linksRecipe.document },
							},
							"internal",
						)
						.pipe(Effect.map((response) => Result.getOrThrow(linksRecipe.decode(response)))),
				);
				const { items: materialized } = yield* readAllPages((after) =>
					service
						.executeForUser(
							"owner",
							null,
							"plugin",
							{
								arguments: args,
								pages: { materialized: { after } },
								source: { kind: "inline", document: materializedRecipe.document },
							},
							"internal",
						)
						.pipe(Effect.map((response) => Result.getOrThrow(materializedRecipe.decode(response)))),
				);
				expect(links).toHaveLength(207);
				expect(materialized).toHaveLength(207);
				expect(new Set(materialized.map((row) => row.externalId))).toEqual(
					new Set(externalIds.slice(0, 205)),
				);
				expect(links.map((row) => row.externalId)).toEqual(
					materialized.map((row) => row.externalId),
				);
			}),
	);
});
