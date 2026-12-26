import type { NamedQuery } from "@ryot-io/contract/modules/ryotql/authored";
import type { RowsPageInfo } from "@ryot-io/contract/modules/ryotql/language";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const MAX_PAGE_ROWS = 1000;
export const MAX_DOCUMENT_QUERIES = 10;

export type PageAudience = "agent" | "screen" | "sandbox" | "internal";

const MIB = 1024 * 1024;

export const PAGE_BUDGET_BYTES = {
	screen: MIB,
	sandbox: MIB,
	agent: 60 * 1024,
	internal: undefined,
} as const satisfies Readonly<Record<PageAudience, number | undefined>>;

/**
 * A grouped aggregate pages by its declared limit; the validator admits that limit only when the
 * aggregate resumes from a cursor (`groupedAggregateResumable`).
 */
export const queryPaging = ({ output }: NamedQuery): null | { readonly limit: number } => {
	if (output.type === "rows") {
		return { limit: output.pagination.limit };
	}
	if (!output.groupBy?.length || output.limit === undefined) {
		return null;
	}
	return { limit: output.limit };
};

type CursorPage = { readonly pageInfo: CursorPageInfo };

type CursorPageInfo = Partial<typeof RowsPageInfo.Type> &
	Pick<typeof RowsPageInfo.Type, "nextCursor">;

export class PaginationError extends Schema.TaggedError<
	PaginationError,
	{ readonly brand: unique symbol }
>()("PaginationError", { reason: Schema.Literals(["cursor-did-not-advance", "stale-page"]) }) {}

const isStale = (page: CursorPage, first: CursorPage) => {
	const revisions = page.pageInfo.sourceRevisions ?? {};
	const initial = first.pageInfo.sourceRevisions ?? {};
	return (
		page.pageInfo.stale === true ||
		Object.keys(revisions).length !== Object.keys(initial).length ||
		Object.entries(revisions).some(([key, revision]) => initial[key] !== revision)
	);
};

const continuation = (page: CursorPage, seen: ReadonlySet<string>) => {
	const { hasMore, nextCursor } = page.pageInfo;
	if (hasMore === false) {
		return null;
	}
	if (nextCursor === "" || (nextCursor === null ? hasMore === true : seen.has(nextCursor))) {
		return new PaginationError({ reason: "cursor-did-not-advance" });
	}
	return nextCursor;
};

/** Throws when `page` is stale or its sources moved since `first`, the first page of the read. */
export const validateCursorPage = (page: CursorPage, first: CursorPage = page) => {
	if (isStale(page, first)) {
		throw new PaginationError({ reason: "stale-page" });
	}
};

/** The cursor after `page`, or null after the last page; shaped as a `getNextPageParam`. */
export const nextPageCursor = (
	page: CursorPage,
	_param?: unknown,
	pages: readonly CursorPage[] = [page],
) => {
	validateCursorPage(page, pages[0]);
	const next = continuation(page, new Set());
	if (next instanceof PaginationError) {
		throw next;
	}
	return next;
};

/**
 * Every item of a cursor-paged read. It follows `hasMore`, never page length: a page may hold fewer
 * rows than its limit. `load` reads the page after a cursor, or the first; with `maxItems`, it stops
 * once it holds that many items and `hasMore` reports whether rows remain beyond them.
 */
export const readAllPages = Effect.fnUntraced(function* <Item, E, R>(
	load: (
		after: string | undefined,
	) => Effect.Effect<
		{
			readonly items: readonly Item[];
			readonly pageInfo: CursorPageInfo & Pick<typeof RowsPageInfo.Type, "hasMore">;
		},
		E,
		R
	>,
	options: { readonly maxItems?: number } = {},
) {
	const items: Item[] = [];
	const seen = new Set<string>();
	let after: string | undefined;
	let first: undefined | CursorPage;
	for (;;) {
		const page = yield* load(after);
		first ??= page;
		if (isStale(page, first)) {
			return yield* new PaginationError({ reason: "stale-page" });
		}
		items.push(...page.items);
		const next = continuation(page, seen);
		if (next instanceof PaginationError) {
			return yield* next;
		}
		if (options.maxItems !== undefined && items.length >= options.maxItems) {
			return {
				items: items.slice(0, options.maxItems),
				hasMore: next !== null || items.length > options.maxItems,
			};
		}
		if (next === null) {
			return { items, hasMore: false };
		}
		seen.add(next);
		after = next;
	}
});
