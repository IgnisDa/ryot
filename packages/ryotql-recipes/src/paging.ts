import { rowsResultSchema } from "@ryot-app/contract/modules/ryotql/language";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { Effect, Result, Schema } from "effect";

export type JsonRow = Readonly<Record<string, JsonValue>>;

export const jsonRowsPage = rowsResultSchema(Schema.Record(Schema.String, JsonValue));

export const decodeJsonRowsPage =
	<A, E>(decodeRow: (row: JsonRow) => Result.Result<A, E>) =>
	(result: unknown) =>
		Result.flatMap(Schema.decodeUnknownResult(jsonRowsPage)(result), ({ items, pageInfo }) =>
			Result.map(Result.all(items.map(decodeRow)), (decoded) => ({
				items: decoded,
				pageInfo: { hasMore: pageInfo.hasMore, nextCursor: pageInfo.nextCursor },
			})),
		);

export const loadCompleteRows = Effect.fn("loadCompleteRows")(function* <A, E, R>(
	query: (
		after?: string,
	) => Effect.Effect<
		{
			readonly items: readonly A[];
			readonly pageInfo: { readonly hasMore: boolean; readonly nextCursor: null | string };
		},
		E,
		R
	>,
) {
	const items: A[] = [];
	let after: string | undefined;
	for (;;) {
		const page = yield* query(after);
		items.push(...page.items);
		if (!page.pageInfo.hasMore) {
			return items;
		}
		const cursor = page.pageInfo.nextCursor;
		if (cursor === null || cursor === after) {
			return yield* Effect.die(new Error("Complete rows query did not advance its cursor"));
		}
		after = cursor;
	}
});
