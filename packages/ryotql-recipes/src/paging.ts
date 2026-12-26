import { rowsResultSchema } from "@ryot-io/contract/modules/ryotql/language";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { Result, Schema } from "effect";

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
