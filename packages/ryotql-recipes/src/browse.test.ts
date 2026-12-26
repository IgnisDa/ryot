import { describe, expect, it } from "bun:test";

import type { BrowseField } from "@ryot-io/contract/modules/filters/browse";
import { PluginId } from "@ryot-io/contract/schema/brands";
import {
	ascending,
	column,
	conditional,
	descending,
	entitySchemaPredicate,
	jsonPath,
	literal,
	table,
} from "@ryot-io/ryotql";
import { compileSort } from "@ryot-io/ryotql/sort";
import { it as effectIt } from "@voila.dev/effect-bun-test";
import { Effect, Result } from "effect";

import { type BrowseSchema, loadEntitySchemaBrowse, nameSortTarget } from "./browse";
import { bindRecipe } from "./test-utils";

const text = (key: string) => ({ namespace: "test", key: `test.${key}` });

const entity = table("entity", "member");
const property = (from: ReturnType<typeof table>, name: string) =>
	jsonPath(column(from, "properties"), name);

const schema = (
	slug: string,
	pluginId: null | string,
	fields: readonly BrowseField[],
): BrowseSchema => ({ slug, pluginId, browse: { fields } });

const local = (slug: string, pluginId: string) =>
	entitySchemaPredicate(entity, slug, { kind: "local", pluginId: PluginId.make(pluginId) });

describe("sort compilation", () => {
	const id = column(entity, "id");

	it("orders by the chosen direction then entity ID, reading null for undeclared schemas", () => {
		const journal = local("journal", "sample");
		const sorts = [
			nameSortTarget(entity),
			{
				key: "rating",
				type: "number",
				label: text("rating"),
				defaultDirection: "desc",
				ascending: text("lowest-first"),
				descending: text("highest-first"),
				branches: [{ when: journal, value: property(entity, "score") }],
			} as const,
		];
		expect(Result.getOrThrow(compileSort(sorts, "name-asc", id)).orderBy).toEqual([
			ascending(column(entity, "name")),
			ascending(id),
		]);
		expect(Result.getOrThrow(compileSort(sorts, "rating-desc", id)).orderBy).toEqual([
			descending(conditional(journal, property(entity, "score"), literal(null))),
			ascending(id),
		]);
		expect(Result.isFailure(compileSort(sorts, "rating", id))).toBe(true);
	});

	it("shows the field's own value for a sort ordered by another one", () => {
		const shown = property(entity, "releasedOn");
		const ordered = property(entity, "releasedInOrFrom");
		const sort = Result.getOrThrow(
			compileSort(
				[
					{
						type: "date",
						key: "released",
						label: text("released"),
						defaultDirection: "desc",
						ascending: text("oldest-first"),
						descending: text("newest-first"),
						branches: [{ shown, value: ordered }],
					},
				],
				"released-desc",
				id,
			),
		);
		expect(sort).toEqual({ shown, orderBy: [descending(ordered), ascending(id)] });
	});
});

describe("schema browse loading", () => {
	effectIt.effect(
		"follows short pages across bounded reads and keeps schemas without a visible definition",
		() =>
			Effect.gen(function* () {
				const schemas = Array.from({ length: 205 }, (_, index) =>
					schema(`schema-${index}`, "plugin", []),
				);
				const requests: (string | undefined)[] = [];
				let batchStart = -100;
				const loaded = yield* loadEntitySchemaBrowse(schemas, (recipe, after) => {
					const bound = bindRecipe(recipe, {});
					expect(bound.document.queries.schemas?.output).toMatchObject({
						pagination: { limit: 100 },
					});
					requests.push(after);
					if (after === undefined) {
						batchStart += 100;
					}
					const visible = schemas
						.slice(batchStart, batchStart + 100)
						.filter(({ slug }) => slug !== "schema-102");
					const from = Number(after ?? 0);
					const to = from + 60;
					return Effect.fromResult(
						bound.decode({
							data: {
								schemas: {
									type: "rows",
									items: visible.slice(from, to),
									pageInfo: {
										limit: 100,
										hasMore: to < visible.length,
										nextCursor: to < visible.length ? String(to) : null,
									},
								},
							},
						}),
					);
				});
				expect(requests).toEqual([undefined, "60", undefined, "60", undefined]);
				expect(loaded).toEqual(
					schemas.map((entry) =>
						entry.slug === "schema-102"
							? { browse: null, slug: entry.slug, pluginId: entry.pluginId }
							: entry,
					),
				);
			}),
	);
});
