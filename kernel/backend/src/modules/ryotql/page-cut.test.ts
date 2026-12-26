import { expect } from "bun:test";

import {
	attachPresentations,
	type EntityPresentationPayload,
} from "@ryot-io/contract/modules/entities/presentation";
import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import type { RowsResult } from "@ryot-io/contract/modules/ryotql/language";
import { UTC } from "@ryot-io/contract/schema/time-zone";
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

const payload = (
	schemaSlug: string,
	data: EntityPresentationPayload["data"],
): EntityPresentationPayload => ({
	data,
	schemaSlug,
	scope: "entity",
	pluginId: "sample",
	context: { now: 0, weekStart: 1, timeZone: UTC, settings: null },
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

it.effect("spends no share on the presentation sources of dropped rows", () =>
	Effect.gen(function* () {
		const rows = rowsOf(["a", "b", "c"]);
		const page = (kept: number, moreAfter: boolean) => ({
			...rows,
			...attachPresentations(
				rows.items.slice(0, kept),
				["first", "second", "third"].map((slug) => payload(slug, { note: slug })),
			),
			pageInfo: { limit: 50, hasMore: moreAfter, nextCursor: moreAfter ? `c${kept - 1}` : null },
		});
		const share = entryBytes("rows", page(2, true));
		const cut = (shareBytes: number) =>
			cutPage("rows", { ...uncut([]), result: page(3, false) }, shareBytes);
		expect(yield* cut(share)).toEqual(page(2, true));
		expect(yield* cut(share - 1)).toEqual(page(1, true));
	}),
);

it.effect("presents more rows only while the presented ones fit the share", () =>
	Effect.gen(function* () {
		const presentedChunks: number[] = [];
		const items = Array.from({ length: 250 }, (_, index) => ({ value: `${index}` }));
		const present = (note: string) => (chunk: readonly { readonly value: string }[]) => {
			presentedChunks.push(chunk.length);
			return Effect.succeed(chunk.map(({ value }) => payload("sample", { note, value })));
		};
		const short = yield* presentLeadingRows(items, undefined, present("short"));
		expect(presentedChunks).toEqual([100, 100, 50]);
		const share = entryBytes("rows", { ...rowsOf([]), ...short });
		presentedChunks.length = 0;
		expect(yield* presentLeadingRows(items, share, present("short"))).toEqual(short);
		expect(presentedChunks).toEqual([100, 100, 50]);
		presentedChunks.length = 0;
		const long = yield* presentLeadingRows(items, share, present("x".repeat(500)));
		expect(presentedChunks).toEqual([100]);
		expect(long.items).toHaveLength(100);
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
