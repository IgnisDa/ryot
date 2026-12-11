import { expect } from "bun:test";

import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import type { RyotQLResult } from "@ryot-io/contract/modules/ryotql/language";
import { UTC } from "@ryot-io/contract/schema/time-zone";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { HmacSigner } from "#platform/storage/hmac-signer";
import { makeAppConfigLayer } from "#testing/effect";

import { computedPage, openComputedPages } from "./computed-page";
import { entryBytes } from "./page-cut";

const execution = { now: 1_000, timeZone: UTC, weekStart: 1 as const };
const letters = ["a", "b", "c", "d", "e"].map((value) => ({ value }));
const key = (query: string) => `recent.${query}`;

const nextCursor = (result: undefined | RyotQLResult) => {
	assert(result?.type === "rows");
	assert(result.pageInfo.nextCursor !== null);
	return result.pageInfo.nextCursor;
};

const page = (
	rows: Readonly<Record<string, ReadonlyArray<Readonly<Record<string, unknown>>>>>,
	pages: Readonly<Record<string, { readonly after?: string; readonly limit?: number }>>,
	identity = "request",
) =>
	Effect.gen(function* () {
		const opened = yield* openComputedPages(pages, Object.keys(rows), identity);
		return {
			now: opened.now,
			response: yield* computedPage({
				rows,
				pages,
				identity,
				execution,
				cursors: opened.cursors,
				budget: { audience: "screen" },
			}),
		};
	});

const invalidCursor = new RyotQLBadRequest({ reason: { code: "invalid-cursor" } });

layer(HmacSigner.layer.pipe(Layer.provide(makeAppConfigLayer())))((test) => {
	test.effect("continues a page at its cursor and its run's clock", () =>
		Effect.gen(function* () {
			const first = yield* page({ rows: letters }, { rows: { limit: 2 } });
			expect(first.now).toBeUndefined();
			expect(first.response.data["rows"]).toMatchObject({
				pageInfo: { limit: 2, hasMore: true },
				items: [{ value: "a" }, { value: "b" }],
			});

			const after = nextCursor(first.response.data["rows"]);
			const second = yield* page({ rows: letters }, { rows: { after, limit: 2 } });
			expect(second.now).toBe(execution.now);
			expect(second.response.data["rows"]).toMatchObject({
				pageInfo: { limit: 2, hasMore: true },
				items: [{ value: "c" }, { value: "d" }],
			});

			const last = yield* page(
				{ rows: letters },
				{ rows: { limit: 2, after: nextCursor(second.response.data["rows"]) } },
			);
			expect(last.response.data["rows"]).toEqual({
				type: "rows",
				items: [{ value: "e" }],
				pageInfo: { limit: 2, hasMore: false, nextCursor: null },
			});
		}),
	);

	test.effect("answers a stale empty page when the rows changed since the cursor", () =>
		Effect.gen(function* () {
			const first = yield* page({ rows: letters }, { rows: { limit: 2 } });
			const after = nextCursor(first.response.data["rows"]);
			const changed = yield* page({ rows: letters.slice(1) }, { rows: { after, limit: 2 } });
			expect(changed.response.data["rows"]).toEqual({
				items: [],
				type: "rows",
				pageInfo: { limit: 2, stale: true, hasMore: false, nextCursor: null },
			});
		}),
	);

	test.effect("rejects a cursor from another request or another query", () =>
		Effect.gen(function* () {
			const first = yield* page({ rows: letters, other: letters }, { rows: { limit: 2 } });
			const after = nextCursor(first.response.data["rows"]);
			assertExitFails(
				yield* Effect.exit(page({ rows: letters }, { rows: { after } }, "another request")),
				invalidCursor,
			);
			assertExitFails(
				yield* Effect.exit(page({ rows: letters, other: letters }, { other: { after } })),
				invalidCursor,
			);
		}),
	);

	test.effect("rejects pages of unknown queries and limits above the maximum", () =>
		Effect.gen(function* () {
			expect(yield* Effect.flip(page({ rows: letters }, { missing: { limit: 2 } }))).toMatchObject({
				reason: { code: "invalid-query" },
			});
			expect(yield* Effect.flip(page({ rows: letters }, { rows: { limit: 1001 } }))).toMatchObject({
				reason: { code: "invalid-query" },
			});
		}),
	);

	test.effect("cuts a page within the audience's byte budget", () =>
		Effect.gen(function* () {
			const wide = Array.from({ length: 40 }, (_, index) => ({ index, text: "x".repeat(4096) }));
			const response = yield* computedPage({
				execution,
				cursors: {},
				pages: undefined,
				identity: "request",
				rows: { rows: wide },
				budget: { audience: "agent" },
			});
			const result = response.data["rows"];
			assert(result?.type === "rows");
			expect(result.items.length).toBeGreaterThan(0);
			expect(result.items.length).toBeLessThan(wide.length);
			expect(result.pageInfo.hasMore).toBe(true);
		}),
	);

	test.effect("cuts each query to a share of a larger response under the name it has there", () =>
		Effect.gen(function* () {
			const wide = Array.from({ length: 40 }, (_, index) => ({ index, text: "x".repeat(4096) }));
			const shareBytes = 50_000;
			const response = yield* computedPage({
				execution,
				cursors: {},
				pages: undefined,
				identity: "request",
				budget: { key, shareBytes },
				rows: { rows: wide, other: letters },
			});
			expect(Object.keys(response.data)).toEqual([key("rows"), key("other")]);
			const rows = response.data[key("rows")];
			assert(rows?.type === "rows");
			expect(rows.pageInfo.hasMore).toBe(true);
			expect(entryBytes(key("rows"), rows)).toBeLessThanOrEqual(shareBytes);
			expect(response.data[key("other")]).toMatchObject({ items: letters });
		}),
	);
});
