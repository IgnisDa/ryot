import { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { ScalarExpression, TableReference } from "@ryot-io/contract/modules/ryotql/authored";
import type { SavedViewDisplayKind } from "@ryot-io/contract/modules/saved-views/schemas";
import { SavedViewDisplayValue } from "@ryot-io/contract/modules/saved-views/schemas";
import { JsonValue } from "@ryot-io/contract/schema/json";
import {
	and,
	ascending,
	castText,
	coalesce,
	column,
	concat,
	conditional,
	contains,
	gte,
	literal,
	or,
	resemblance,
	resembles,
	selectedField,
	selectedRows,
	startsWith,
	subtract,
} from "@ryot-io/ryotql";
import type { RowsQuery } from "@ryot-io/ryotql/filters";
import { Result, Schema } from "effect";

/**
 * The `librarySearch` query of exact matches, best first, and the `librarySimilar` query global search
 * falls back to when nothing matches exactly. A hit's `rank` orders it, lower first; a similar hit's is
 * how far its spelling is from the query.
 */
export const librarySearchQueries = (input: {
	readonly source: RowsQuery;
	readonly entity: TableReference;
	readonly search: ScalarExpression;
	readonly image?: ScalarExpression;
	readonly searchExpressions: readonly [ScalarExpression, ...ScalarExpression[]];
	readonly subtitle?: {
		readonly expression: ScalarExpression;
		readonly displayKind: SavedViewDisplayKind;
	};
}) => {
	const { orderBy } = input.source.output;
	const matching = (predicate: typeof contains, text: ScalarExpression) =>
		or(...input.searchExpressions.map((expression) => predicate(castText(expression), text)));
	const rank = conditional(
		matching(startsWith, input.search),
		literal(0),
		conditional(matching(contains, concat(literal(" "), input.search)), literal(1), literal(2)),
	);
	const distance = subtract(
		literal(1),
		input.searchExpressions
			.map((expression) => coalesce(resemblance(castText(expression), input.search), literal(0)))
			.reduce<ScalarExpression>(
				(best, next) => conditional(gte(best, next), best, next),
				literal(0),
			),
	);
	if ("type" in orderBy) {
		throw new Error("Library search requires fixed source ordering");
	}
	const query = (match: typeof contains, order: ScalarExpression) =>
		selectedRows(input.source.from, {
			limit: 5,
			joins: input.source.joins,
			orderBy: [ascending(order), ...orderBy, ascending(column(input.entity, "id"))],
			where: and(
				...(input.source.where ? [input.source.where] : []),
				matching(match, input.search),
			),
			selection: {
				rank: selectedField(order, Schema.Finite),
				name: selectedField(column(input.entity, "name"), Schema.String),
				entityId: selectedField(column(input.entity, "id"), Schema.String),
				image: selectedField(input.image ?? literal(null), Schema.NullOr(AssetLocator)),
				subtitle: selectedField(input.subtitle?.expression ?? literal(null), JsonValue),
			},
		}).document;
	return { librarySearch: query(contains, rank), librarySimilar: query(resembles, distance) };
};

const hit = Schema.Struct({
	name: Schema.String,
	rank: Schema.Finite,
	subtitle: JsonValue,
	entityId: Schema.String,
	image: Schema.NullOr(AssetLocator),
});
const envelope = Schema.Struct({ data: Schema.Record(Schema.String, Schema.Unknown) });
const hitsResult = Schema.Struct({ items: Schema.Array(hit), type: Schema.Literal("rows") });
const countResult = Schema.Struct({
	type: Schema.Literal("aggregate"),
	items: Schema.Array(Schema.Struct({ count: Schema.Finite })),
});

const decodeHits = (
	hits: unknown,
	query: "librarySearch" | "librarySimilar",
	subtitleKind: null | SavedViewDisplayKind,
) =>
	Result.gen(function* () {
		const { data } = yield* Schema.decodeUnknownResult(envelope)(hits);
		const page = yield* Schema.decodeUnknownResult(hitsResult)(data[query]);
		if (new Set(page.items.map((item) => item.entityId)).size !== page.items.length) {
			return yield* Result.fail(new Error("Library search contains duplicate entities"));
		}
		return yield* Result.all(
			page.items.map((item) =>
				Result.map(
					Schema.decodeUnknownResult(Schema.NullOr(SavedViewDisplayValue))(
						subtitleKind === null ? null : { value: item.subtitle, displayKind: subtitleKind },
					),
					(subtitle) => ({ ...item, subtitle }),
				),
			),
		);
	});

export const decodeLibrarySimilar = (hits: unknown, subtitleKind: null | SavedViewDisplayKind) =>
	Result.map(decodeHits(hits, "librarySimilar", subtitleKind), (items) => ({
		hits: items,
		total: items.length,
	}));

/** Without a `count`, the hits are every match. */
export const decodeLibrarySearch = (
	hits: unknown,
	count: undefined | { readonly response: unknown },
	subtitleKind: null | SavedViewDisplayKind,
) =>
	Result.gen(function* () {
		const decoded = yield* decodeHits(hits, "librarySearch", subtitleKind);
		if (count === undefined) {
			return { hits: decoded, total: decoded.length };
		}
		const countEnvelope = yield* Schema.decodeUnknownResult(envelope)(count.response);
		const totals = yield* Schema.decodeUnknownResult(countResult)(
			countEnvelope.data["librarySearch"],
		);
		const total = totals.items[0];
		if (totals.items.length !== 1 || total === undefined) {
			return yield* Result.fail(new Error("Library search count must contain one row"));
		}
		return { hits: decoded, total: total.count };
	});
