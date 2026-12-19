import { expect, it } from "bun:test";

import { Effect } from "effect";

import { aggregate, column, field, groupAscending, measure, rows } from "./index";
import {
	nextPageCursor,
	PaginationError,
	queryPaging,
	readAllPages,
	validateCursorPage,
} from "./paging";

const entity = { table: "entity", alias: "entity" };
const count = measure("count", { function: "count" });
const grouped = aggregate(entity, {
	limit: 5,
	measures: [count],
	orderBy: [groupAscending("name")],
	groupBy: [field("name", column(entity, "name"))],
});

it("pages rows and grouped aggregates by their declared limit", () => {
	expect(queryPaging(rows(entity, { limit: 7, fields: [] }))).toEqual({ limit: 7 });
	expect(queryPaging(grouped)).toEqual({ limit: 5 });
});

it("does not page ungrouped aggregates or grouped aggregates without a limit", () => {
	expect(queryPaging(aggregate(entity, { measures: [count] }))).toBeNull();
	const { limit: _, ...unlimited } = grouped.output;
	expect(queryPaging({ ...grouped, output: unlimited })).toBeNull();
});

const page = (items: readonly number[], nextCursor: null | string, revision = 1) => ({
	items,
	pageInfo: { nextCursor, hasMore: nextCursor !== null, sourceRevisions: { source: revision } },
});

const failureReason = (load: Parameters<typeof readAllPages<number, never, never>>[0]) =>
	Effect.runSync(Effect.flip(readAllPages(load))).reason;

it("reads every page, following hasMore through pages shorter than their limit", () => {
	const requests: (string | undefined)[] = [];
	const result = Effect.runSync(
		readAllPages((after) =>
			Effect.sync(() => {
				requests.push(after);
				return after === undefined ? page([1], "second") : page([2, 3], null);
			}),
		),
	);
	expect(requests).toEqual([undefined, "second"]);
	expect(result).toEqual({ hasMore: false, items: [1, 2, 3] });
});

it("stops once it holds maxItems across short pages and reports what remains", () => {
	const pages = [page([1], "cursor-1"), page([2, 3], "cursor-2"), page([4], null)];
	const requests: (string | undefined)[] = [];
	const read = (maxItems: number) =>
		Effect.runSync(
			readAllPages(
				(after) =>
					Effect.sync(() => {
						requests.push(after);
						return pages[requests.length - 1] ?? page([], null);
					}),
				{ maxItems },
			),
		);
	expect(read(2)).toEqual({ items: [1, 2], hasMore: true });
	expect(requests).toEqual([undefined, "cursor-1"]);
	requests.length = 0;
	expect(read(3)).toEqual({ hasMore: true, items: [1, 2, 3] });
	requests.length = 0;
	expect(read(4)).toEqual({ hasMore: false, items: [1, 2, 3, 4] });
	expect(requests).toEqual([undefined, "cursor-1", "cursor-2"]);
});

it("fails a repeated or missing continuation instead of looping", () => {
	const requests: (string | undefined)[] = [];
	expect(
		failureReason((after) =>
			Effect.sync(() => {
				requests.push(after);
				return page([requests.length], "repeated");
			}),
		),
	).toBe("cursor-did-not-advance");
	expect(requests).toEqual([undefined, "repeated"]);
	expect(
		failureReason(() =>
			Effect.succeed({ items: [1], pageInfo: { hasMore: true, nextCursor: null } }),
		),
	).toBe("cursor-did-not-advance");
	expect(() => nextPageCursor({ pageInfo: { hasMore: true, nextCursor: "" } })).toThrow(
		PaginationError,
	);
	expect(nextPageCursor({ pageInfo: { hasMore: false, nextCursor: "ignored" } })).toBeNull();
});

it("fails a stale page or one whose sources moved since the first page", () => {
	expect(
		failureReason((after) =>
			Effect.succeed(after === undefined ? page([1], "next") : page([2], null, 2)),
		),
	).toBe("stale-page");
	expect(
		failureReason(() =>
			Effect.succeed({ items: [], pageInfo: { stale: true, hasMore: false, nextCursor: null } }),
		),
	).toBe("stale-page");
	expect(() => validateCursorPage(page([2], null, 2), page([1], "next"))).toThrow(PaginationError);
	expect(nextPageCursor(page([2], "third"), "next", [page([1], "next"), page([2], "third")])).toBe(
		"third",
	);
});
