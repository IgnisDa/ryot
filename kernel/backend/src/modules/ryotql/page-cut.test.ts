import { expect } from "bun:test";

import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import type { RowsResult } from "@ryot-io/contract/modules/ryotql/language";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { cutPage, entryBytes, fixedEntriesBytes, presentLeadingRows } from "./page-cut";

const rowsOf = (values: readonly string[]): RowsResult => ({
	type: "rows",
	items: values.map((value) => ({ value })),
	pageInfo: { limit: 50, hasMore: false, nextCursor: null },
});

const uncut = (
	values: readonly string[],
	moreAfter = false,
	cursor = (index: number) => `c${index}`,
) => ({
	moreAfter,
	result: rowsOf(values),
	cursorAt: (index: number) => Effect.succeed(cursor(index)),
});

const fitting = (values: readonly string[], cursor: null | string) =>
	entryBytes("rows", {
		...rowsOf(values),
		pageInfo: { limit: 50, nextCursor: cursor, hasMore: cursor !== null },
	});

const longThirdCursor = (index: number) => (index === 2 ? "x".repeat(40) : `c${index}`);

it.effect("drops a row when the cursor would overflow the share", () =>
	Effect.gen(function* () {
		const share = fitting(["a", "b", "c"], "c2");
		expect(
			yield* cutPage("rows", uncut(["a", "b", "c", "d"], false, longThirdCursor), share),
		).toEqual({ ...rowsOf(["a", "b"]), pageInfo: { limit: 50, hasMore: true, nextCursor: "c1" } });
	}),
);

it.effect("fails when not even an empty page fits its share", () =>
	Effect.gen(function* () {
		const share = fitting([], null);
		expect(yield* cutPage("rows", uncut([]), share)).toEqual(rowsOf([]));
		assertExitFails(
			yield* Effect.exit(cutPage("rows", uncut([]), share - 1)),
			new RyotQLBadRequest({
				reason: { query: "rows", limitBytes: share - 1, code: "row-too-large" },
			}),
		);
	}),
);

it.effect("stops presenting once the presented rows pass the share", () =>
	Effect.gen(function* () {
		const presentedChunks: string[][] = [];
		const values = Array.from({ length: 250 }, (_, index) => `${index}`.padStart(8, "0"));
		const present = (chunk: readonly { readonly value: string }[]) => {
			presentedChunks.push(chunk.map((item) => item.value));
			return Effect.succeed(chunk.map((item) => ({ value: `${item.value}!` })));
		};
		const items = values.map((value) => ({ value }));
		const presented = yield* presentLeadingRows(
			items,
			entryBytes("rows", rowsOf(values.slice(0, 50))),
			present,
		);
		expect(presentedChunks).toEqual([values.slice(0, 100)]);
		expect(presented).toEqual(values.slice(0, 100).map((value) => ({ value: `${value}!` })));
		presentedChunks.length = 0;
		expect(yield* presentLeadingRows(items, undefined, present)).toHaveLength(250);
		expect(presentedChunks).toEqual([
			values.slice(0, 100),
			values.slice(100, 200),
			values.slice(200),
		]);
	}),
);

it.effect("measures unpaged entries whole and fails on the one that does not fit", () =>
	Effect.gen(function* () {
		const first = rowsOf(["a"]);
		const second = rowsOf(["b", "c"]);
		const total = entryBytes("first", first) + entryBytes("second", second);
		expect(
			yield* fixedEntriesBytes(
				[
					["first", first],
					["second", second],
				],
				total,
			),
		).toBe(total);
		assertExitFails(
			yield* Effect.exit(
				fixedEntriesBytes(
					[
						["first", first],
						["second", second],
					],
					total - 1,
				),
			),
			new RyotQLBadRequest({
				reason: {
					query: "second",
					code: "row-too-large",
					limitBytes: total - 1 - entryBytes("first", first),
				},
			}),
		);
	}),
);
