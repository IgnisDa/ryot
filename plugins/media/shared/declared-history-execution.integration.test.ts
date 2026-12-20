import { expect } from "bun:test";

import { stampRyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import { PluginId, PluginPackageId, PluginRevisionId } from "@ryot-io/contract/schema/brands";
import { unavailableComputedQueriesLayer } from "@ryot-io/kernel-backend/modules/ryotql/computed.test-support";
import { RyotQLService } from "@ryot-io/kernel-backend/modules/ryotql/service";
import { DatabaseSession } from "@ryot-io/kernel-backend/platform/db/session";
import * as tables from "@ryot-io/kernel-backend/schema/tables/combined";
import { makeAppConfigLayer } from "@ryot-io/kernel-backend/testing/effect";
import { isolatedDatabaseLayer } from "@ryot-io/kernel-backend/testing/isolated-database";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer, Result } from "effect";

import { mediaDeclaredQueries } from "../manifest/queries";
import { personRecipes } from "./person-recipes";
import { podcastRecipes } from "./podcast-recipes";
import { showRecipes } from "./show-recipes";

const occurredAt = new Date("2026-11-09T12:00:00Z");
const createdAt = new Date("2026-11-09T13:00:00Z");
const events = (
	[
		["show-parent", "show", "review"],
		["show-complete", "episode", "complete"],
		["show-season", "season", "review"],
		["show-progress", "episode", "progress"],
		["show-review", "episode", "review"],
		["podcast-parent", "podcast", "review"],
		["podcast-complete", "podcast-episode", "complete"],
		["podcast-progress", "podcast-episode", "progress"],
		["podcast-review", "podcast-episode", "review"],
		["unrelated", "other-episode", "complete"],
	] as const
).map(([id, entityId, eventSchemaSlug]) => ({
	id,
	entityId,
	occurredAt,
	eventSchemaSlug,
	userId: "owner",
	eventSchemaPluginId: "media",
	properties: { rating: 80, text: "Review text" },
	createdAt: eventSchemaSlug === "review" && id.endsWith("-review") ? occurredAt : createdAt,
}));
const seed = Effect.gen(function* () {
	const session = yield* DatabaseSession;
	yield* session.run((db) =>
		Effect.gen(function* () {
			yield* db.insert(tables.user).values([
				{ id: "owner", name: "Owner", email: "declared-history@test.local" },
				{ id: "other", name: "Other", email: "other-history@test.local" },
			]);
			yield* db
				.insert(tables.plugin)
				.values({ id: "media", status: "inactive", packageId: PluginPackageId.make("ryot/media") });
			yield* db.insert(tables.entity).values(
				(
					[
						["show", "show"],
						["person", "person"],
						["season", "show-season"],
						["alternate-season", "show-season"],
						["episode", "show-episode"],
						["podcast", "podcast"],
						["podcast-episode", "podcast-episode"],
						["other", "show"],
						["other-season", "show-season"],
						["other-episode", "show-episode"],
					] as const
				).map(([id, slug]) => ({
					id,
					name: id,
					userId: "owner",
					entitySchemaSlug: slug,
					entitySchemaPluginId: "media",
					properties: { seasonNumber: 1, episodeNumber: 1 },
				})),
			);
			yield* db.insert(tables.relationship).values(
				(
					[
						["show", "season", "show-to-show-season"],
						["show", "alternate-season", "show-to-show-season"],
						["season", "episode", "show-season-to-show-episode"],
						["alternate-season", "episode", "show-season-to-show-episode"],
						["podcast", "podcast-episode", "podcast-to-podcast-episode"],
						["other", "other-season", "show-to-show-season"],
						["other-season", "other-episode", "show-season-to-show-episode"],
					] as const
				).map(([sourceEntityId, targetEntityId, relationshipSchemaSlug], index) => ({
					sourceEntityId,
					targetEntityId,
					id: `r${index}`,
					userId: "owner",
					relationshipSchemaSlug,
					relationshipSchemaPluginId: "media",
				})),
			);
			yield* db
				.insert(tables.entity)
				.values({
					userId: "owner",
					name: "Weekend",
					id: "collection",
					entitySchemaSlug: "collection",
				});
			yield* db
				.insert(tables.event)
				.values([
					...events,
					{
						createdAt,
						occurredAt,
						userId: "other",
						entityId: "episode",
						id: "foreign-episode",
						eventSchemaSlug: "review",
						eventSchemaPluginId: "media",
					},
					{
						createdAt,
						occurredAt,
						userId: "owner",
						entityId: "person",
						id: "person-review",
						eventSchemaSlug: "review",
						eventSchemaPluginId: "media",
					},
					{
						createdAt,
						occurredAt,
						userId: "owner",
						entityId: "person",
						id: "person-progress",
						eventSchemaSlug: "progress",
						eventSchemaPluginId: "media",
					},
					...["show", "person"].map((entityId) => ({
						createdAt,
						occurredAt,
						userId: "owner",
						entityId: "collection",
						properties: { entityId },
						id: `${entityId}-grouped`,
						eventSchemaSlug: "add-entity-to-collection",
					})),
				]);
		}),
	);
});
const database = Layer.merge(
	RyotQLService.layer.pipe(Layer.provide(unavailableComputedQueriesLayer)),
	Layer.effectDiscard(seed),
).pipe(
	Layer.provideMerge(isolatedDatabaseLayer("declared_history")),
	Layer.provide(makeAppConfigLayer()),
);
const reference = { kind: "self" } as const;
const actor = {
	pluginId: PluginId.make("media"),
	pluginRevisionId: PluginRevisionId.make("revision"),
};

layer(database)((test) => {
	test.effect("pages declared history by occurrence, creation and ID across visible subjects", () =>
		Effect.gen(function* () {
			const service = yield* RyotQLService;
			for (const entityId of ["show", "podcast"]) {
				const ids: unknown[] = [];
				let after: string | undefined;
				do {
					const response = yield* service.executeForUser(
						"owner",
						null,
						"plugin",
						{
							arguments: { entityId },
							pages: { history: { after, limit: 2 } },
							source: {
								kind: "inline",
								document: stampRyotQLDocument(
									"media",
									mediaDeclaredQueries["title-history"].document,
								),
							},
						},
						"internal",
						"standard",
						actor,
					);
					const history = response.data.history;
					assert(history?.type === "rows");
					ids.push(...history.items.map((row) => row["id"]));
					after = history.pageInfo.nextCursor ?? undefined;
				} while (after);
				const expected =
					entityId === "show"
						? ["season", "progress", "parent", "grouped", "complete", "review"]
						: ["progress", "parent", "complete", "review"];
				expect(ids).toEqual(expected.map((kind) => `${entityId}-${kind}`));
			}
		}),
	);
	test.effect("decodes Activity subjects and excludes non-review events for creators", () =>
		Effect.gen(function* () {
			const service = yield* RyotQLService;
			for (const [entityId, recipe] of [
				["show", showRecipes.historyRecipe({ reference })],
				["podcast", podcastRecipes.historyRecipe({ reference })],
				["person", personRecipes.historyRecipe({ reference })],
			] as const) {
				const response = yield* service.executeForUser(
					"owner",
					null,
					"plugin",
					{
						arguments: { entityId },
						source: { kind: "inline", document: stampRyotQLDocument("media", recipe.document) },
					},
					"internal",
					"standard",
					actor,
				);
				const decoded = recipe.decode(response);
				assert(decoded._tag === "Success");
				if (entityId === "show") {
					expect(decoded.success.items).toMatchObject([
						{ kind: "season", text: "Review text", season: { id: "season", seasonNumber: 1 } },
						{
							kind: "episode",
							eventSchemaSlug: "progress",
							episode: { id: "episode", seasonNumber: 1, episodeNumber: 1 },
						},
						{ rating: 80, kind: "parent", eventSchemaSlug: "review" },
						{ kind: "collection", collection: { name: "Weekend", id: "collection" } },
						{ kind: "episode", consumptionMinutes: null, eventSchemaSlug: "complete" },
						{ kind: "episode", eventSchemaSlug: "review" },
					]);
				} else if (entityId === "podcast") {
					expect(decoded.success.items.map(({ kind }) => kind)).toEqual<unknown>([
						"episode",
						"parent",
						"episode",
						"episode",
					]);
				} else {
					expect(decoded.success.items.map(({ id }) => id)).toEqual<unknown>([
						"person-review",
						"person-grouped",
					]);
				}
			}
		}),
	);
	test.effect("rejects malformed cursors and prevents rebinding a history cursor", () =>
		Effect.gen(function* () {
			const service = yield* RyotQLService;
			const recipe = showRecipes.historyRecipe({ reference });
			const source = {
				kind: "inline",
				document: stampRyotQLDocument("media", recipe.document),
			} as const;
			const execute = (entityId: string, after?: string) =>
				service.executeForUser(
					"owner",
					null,
					"plugin",
					{ source, arguments: { entityId }, pages: { history: { after, limit: 2 } } },
					"internal",
					"standard",
					actor,
				);
			const cursorError = new RyotQLBadRequest({ reason: { code: "invalid-cursor" } });
			assertExitFails(yield* Effect.exit(execute("show", "invalid")), cursorError);
			const first = Result.getOrThrow(recipe.decode(yield* execute("show")));
			const after = first.pageInfo.nextCursor;
			assert(after);
			assertExitFails(yield* Effect.exit(execute("podcast", after)), cursorError);
		}),
	);
});
