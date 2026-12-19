import type { QueryExecution, RyotQLResult } from "@ryot-io/contract/modules/ryotql/language";
import type { ExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import { MAX_PAGE_ROWS, PAGE_BUDGET_BYTES, type PageAudience } from "@ryot-io/ryotql/paging";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { stableStringify } from "@ryot-io/ts-utils/json";
import { Effect, Schema } from "effect";

import { cursorError, openCursor, sealCursor } from "./cursor";
import { invalidQuery } from "./errors";
import { cutPage, responseOverheadBytes, splitBudget } from "./page-cut";

const CURSOR_PURPOSE = "ryotql-computed-cursor";

const ComputedCursor = Schema.Struct({
	now: Schema.Finite,
	hash: Schema.String,
	identity: Schema.String,
	offset: Schema.Int.check(Schema.isGreaterThan(0)),
});
type ComputedCursor = typeof ComputedCursor.Type;

type ComputedRows = Readonly<Record<string, ReadonlyArray<Readonly<Record<string, unknown>>>>>;

const queryIdentity = (identity: string, query: string) =>
	sha256Hex(stableStringify({ query, identity }));

export const openComputedPages = Effect.fn("openComputedPages")(function* (
	pages: ExecutionRequest["pages"],
	queries: ReadonlyArray<string>,
	identity: string,
) {
	const cursors: Record<string, ComputedCursor> = {};
	let now: number | undefined;
	for (const [name, page] of Object.entries(pages ?? {})) {
		if (!queries.includes(name)) {
			return yield* invalidQuery("Page references an unknown query");
		}
		if (page.limit !== undefined && page.limit > MAX_PAGE_ROWS) {
			return yield* invalidQuery(
				`Page limit for '${name}' must be an integer from 1 to ${MAX_PAGE_ROWS}`,
			);
		}
		if (page.after === undefined) {
			continue;
		}
		const cursor = yield* Schema.decodeUnknownEffect(ComputedCursor)(
			yield* openCursor(CURSOR_PURPOSE, page.after),
		).pipe(Effect.mapError(cursorError));
		if (
			cursor.identity !== queryIdentity(identity, name) ||
			(now !== undefined && cursor.now !== now)
		) {
			return yield* cursorError();
		}
		now = cursor.now;
		cursors[name] = cursor;
	}
	return { now, cursors };
});

export type ComputedPageBudget =
	| { readonly audience: PageAudience }
	| { readonly shareBytes: number; readonly key: (query: string) => string };

export const computedPage = Effect.fn("computedPage")(function* (input: {
	readonly identity: string;
	readonly rows: ComputedRows;
	readonly execution: QueryExecution;
	readonly budget: ComputedPageBudget;
	readonly pages: ExecutionRequest["pages"];
	readonly cursors: Readonly<Record<string, ComputedCursor>>;
}) {
	const entries = Object.entries(input.rows);
	const { budget } = input;
	const audienceBytes = "audience" in budget ? PAGE_BUDGET_BYTES[budget.audience] : undefined;
	const share =
		"shareBytes" in budget
			? budget.shareBytes
			: audienceBytes &&
				splitBudget(audienceBytes, responseOverheadBytes(input.execution), 0, entries.length);
	const key = "key" in budget ? budget.key : (query: string) => query;
	const data: (readonly [string, RyotQLResult])[] = [];
	for (const [name, items] of entries) {
		const limit = input.pages?.[name]?.limit ?? MAX_PAGE_ROWS;
		const hash = sha256Hex(stableStringify(items));
		const cursor = input.cursors[name];
		if (cursor !== undefined && cursor.hash !== hash) {
			data.push([
				key(name),
				{
					items: [],
					type: "rows",
					pageInfo: { limit, stale: true, hasMore: false, nextCursor: null },
				},
			]);
			continue;
		}
		const offset = cursor?.offset ?? 0;
		const page = items.slice(offset, offset + limit);
		const moreAfter = offset + page.length < items.length;
		const identity = queryIdentity(input.identity, name);
		data.push([
			key(name),
			yield* cutPage(
				key(name),
				{
					moreAfter,
					result: {
						items: page,
						type: "rows",
						pageInfo: { limit, nextCursor: null, hasMore: moreAfter },
					},
					cursorAt: (index) =>
						sealCursor(CURSOR_PURPOSE, {
							hash,
							identity,
							now: input.execution.now,
							offset: offset + index + 1,
						}),
				},
				share,
			),
		]);
	}
	return { execution: input.execution, data: Object.fromEntries(data) };
});
