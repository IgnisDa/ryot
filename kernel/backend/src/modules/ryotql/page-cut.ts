import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import type { QueryExecution, RyotQLResult } from "@ryot-io/contract/modules/ryotql/language";
import { jsonByteLength } from "@ryot-io/ts-utils/json";
import { Effect } from "effect";

export type UncutPage<R> = {
	readonly moreAfter: boolean;
	readonly result: RyotQLResult;
	readonly cursorAt: (index: number) => Effect.Effect<string, never, R>;
};

type PageInfo = NonNullable<RyotQLResult["pageInfo"]>;

const PRESENTATION_CHUNK_ROWS = 100;

const bytesOf = (value: unknown) => jsonByteLength(value) ?? Number.POSITIVE_INFINITY;

export const responseOverheadBytes = (execution: QueryExecution) =>
	bytesOf({ data: {}, execution });

/** The bytes a named result adds to a response's `data`: its `"name":result` entry and a comma. */
export const entryBytes = (name: string, result: RyotQLResult) => bytesOf({ [name]: result }) - 1;

export const splitBudget = (
	budget: number,
	overhead: number,
	fixedBytes: number,
	pageableCount: number,
) => (pageableCount === 0 ? 0 : Math.floor((budget - overhead - fixedBytes) / pageableCount));

const rowTooLarge = (query: string, limitBytes: number) =>
	new RyotQLBadRequest({ reason: { query, limitBytes, code: "row-too-large" } });

export const fixedEntriesBytes = Effect.fnUntraced(function* (
	entries: ReadonlyArray<readonly [string, RyotQLResult]>,
	availableBytes: number,
) {
	let used = 0;
	for (const [name, result] of entries) {
		const bytes = entryBytes(name, result);
		if (used + bytes > availableBytes) {
			return yield* rowTooLarge(name, availableBytes - used);
		}
		used += bytes;
	}
	return used;
});

const withPage = <T extends RyotQLResult>(result: T, kept: number, pageInfo: PageInfo): T => ({
	...result,
	pageInfo,
	items: result.items.slice(0, kept),
});

/**
 * Presentations of leading rows, read a chunk at a time until the rows alone pass the share, since
 * the cut keeps only a leading page of them.
 */
export const presentLeadingRows = Effect.fnUntraced(function* <T, P, E, R>(
	items: readonly T[],
	shareBytes: number | undefined,
	present: (chunk: readonly T[]) => Effect.Effect<readonly P[], E, R>,
) {
	const presented: P[] = [];
	let bytes = 0;
	for (let offset = 0; offset < items.length; offset += PRESENTATION_CHUNK_ROWS) {
		if (shareBytes !== undefined && bytes > shareBytes) {
			break;
		}
		const chunk = items.slice(offset, offset + PRESENTATION_CHUNK_ROWS);
		presented.push(...(yield* present(chunk)));
		bytes += chunk.reduce((sum, item) => sum + bytesOf(item), 0);
	}
	return presented;
});

/**
 * The longest leading page of a query whose entry, its cursor included, fits `shareBytes`; without a
 * share every row is kept. Fails when not even the first row, or an empty page, fits.
 */
export const cutPage = Effect.fnUntraced(function* <R>(
	name: string,
	uncut: UncutPage<R>,
	shareBytes: number | undefined,
) {
	const { result, moreAfter } = uncut;
	const pageInfo = result.pageInfo;
	if (pageInfo === undefined || pageInfo.stale === true) {
		return result;
	}
	const total = result.items.length;
	if (shareBytes === undefined) {
		return withPage(
			result,
			total,
			moreAfter
				? { ...pageInfo, hasMore: true, nextCursor: yield* uncut.cursorAt(total - 1) }
				: { ...pageInfo, hasMore: false, nextCursor: null },
		);
	}
	const sizes: number[] = [];
	let used = entryBytes(
		name,
		withPage(result, 0, { ...pageInfo, hasMore: true, nextCursor: null }),
	);
	for (const item of result.items) {
		const bytes = bytesOf(item) + (sizes.length === 0 ? 0 : 1);
		if (used + bytes > shareBytes) {
			break;
		}
		sizes.push(bytes);
		used += bytes;
	}
	let kept = sizes.length;
	// `false` is one byte longer than the `true` measured above.
	if (kept === total && !moreAfter && used + 1 <= shareBytes) {
		return withPage(result, kept, { ...pageInfo, hasMore: false, nextCursor: null });
	}
	while (kept > 0) {
		const nextCursor = yield* uncut.cursorAt(kept - 1);
		if (used + bytesOf(nextCursor) - bytesOf(null) <= shareBytes) {
			return withPage(result, kept, { ...pageInfo, nextCursor, hasMore: true });
		}
		kept -= 1;
		used -= sizes[kept] ?? 0;
	}
	return yield* rowTooLarge(name, shareBytes);
});
