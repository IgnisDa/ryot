import { expect } from "bun:test";

import { EntityId, UserId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { Message } from "@ryot-io/i18n/message";
import { column, defineRecipe, isNull, selectedField, selectedRows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Result, Schema } from "effect";

import {
	installRevisionPackage,
	revisionDatabaseLayer,
	revisionPackage,
	revisionScripts,
} from "#modules/plugins/packages/revision.test-support";
import { DatabaseSession } from "#platform/db/session";
import { entity } from "#schema/tables/entities";
import { makeAppConfigLayer } from "#testing/effect";

import { RyotQLEngine } from "./engine";

const owner = UserId.make("owner");

const entitiesRecipe = (unrestrictedOnly: boolean) => {
	const source = table("entity", "entity");
	return defineRecipe({
		map: ({ entities }) => Result.succeed(entities.items),
		queries: {
			entities: selectedRows(source, {
				limit: 10,
				...(unrestrictedOnly ? { where: isNull(column(source, "restriction")) } : {}),
				selection: {
					id: selectedField(column(source, "id"), EntityId),
					name: selectedField(column(source, "name"), Schema.String),
					restriction: selectedField(column(source, "restriction"), Schema.NullOr(Message)),
					properties: selectedField(
						column(source, "properties"),
						Schema.Record(Schema.String, JsonValue),
					),
				},
			}),
		},
	});
};

class RestrictionFixture extends Context.Service<
	RestrictionFixture,
	{ readonly pluginId: string }
>()(
	"@ryot-io/kernel-backend/modules/ryotql/content-restriction.integration.test/RestrictionFixture",
) {}

const fixtureLayer = Layer.unwrap(
	Effect.gen(function* () {
		const base = revisionPackage("restriction-catalog", "one", "title");
		const [titleSchema] = base.manifest.entitySchemas;
		assert(titleSchema);
		const manifest = {
			...base.manifest,
			entitySchemas: [
				{
					...titleSchema,
					restriction: {
						property: "adult",
						retainedProperties: ["year"],
						label: { key: "test.restricted-title" },
					},
					propertiesSchema: {
						fields: {
							year: { type: "integer", description: "Year", label: { key: "test.year" } },
							adult: { type: "boolean", description: "Adult", label: { key: "test.adult" } },
							summary: { type: "string", description: "Summary", label: { key: "test.summary" } },
						},
					},
				},
			],
		} as const;
		const installed = yield* installRevisionPackage({
			...base,
			manifest,
			scripts: revisionScripts(manifest, "one"),
		});
		return Layer.merge(
			RyotQLEngine.layer,
			Layer.succeed(RestrictionFixture, { pluginId: installed.pluginId }),
		);
	}),
).pipe(Layer.provideMerge(revisionDatabaseLayer));

const seedTitle = Effect.fnUntraced(function* (id: string, adult: null | boolean) {
	const { pluginId } = yield* RestrictionFixture;
	yield* (yield* DatabaseSession).run((db) =>
		db
			.insert(entity)
			.values({
				id,
				externalId: id,
				name: `Title ${id}`,
				entitySchemaSlug: "title",
				entitySchemaPluginId: pluginId,
				properties: { year: 1999, summary: "Plot", ...(adult === null ? {} : { adult }) },
			}),
	);
});

const readTitles = Effect.fnUntraced(function* (restricted: boolean, unrestrictedOnly: boolean) {
	const recipe = entitiesRecipe(unrestrictedOnly);
	const response = yield* (yield* RyotQLEngine).execute(
		{
			restricted,
			type: "user",
			userId: owner,
			language: null,
			audience: "kernel",
			accessClass: "standard",
		},
		{ arguments: {}, source: { kind: "inline", document: recipe.document } },
		"screen",
	);
	assert(response.kind === "document");
	const rows = Result.getOrThrow(recipe.decode(response.response));
	return new Map(rows.map((row) => [row.id, row]));
});

layer(fixtureLayer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect(
		"withholds a flagged title's name and unretained properties only from a restricted reader",
		() =>
			Effect.gen(function* () {
				const { pluginId } = yield* RestrictionFixture;
				yield* seedTitle("flagged", true);
				yield* seedTitle("clear", false);
				yield* seedTitle("unknown", null);

				const restricted = yield* readTitles(true, false);
				expect(restricted.get(EntityId.make("flagged"))).toEqual({
					name: "",
					properties: { year: 1999 },
					id: EntityId.make("flagged"),
					restriction: { namespace: pluginId, key: "test.restricted-title" },
				});
				for (const id of ["clear", "unknown"]) {
					expect(restricted.get(EntityId.make(id))).toMatchObject({
						restriction: null,
						name: `Title ${id}`,
						properties: { year: 1999, summary: "Plot" },
					});
				}
				expect([...(yield* readTitles(true, true)).keys()].sort()).toEqual<string[]>([
					"clear",
					"unknown",
				]);

				expect((yield* readTitles(false, false)).get(EntityId.make("flagged"))).toEqual({
					restriction: null,
					name: "Title flagged",
					id: EntityId.make("flagged"),
					properties: { year: 1999, adult: true, summary: "Plot" },
				});
			}),
		testTimeout,
	);
});
