import {
	attachPresentations,
	ENTITY_PRESENTATION_FIELD,
	type EntityPresentationPayload,
} from "@ryot-io/contract/modules/entities/presentation";
import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import type { QueryExecution, RyotQLResult } from "@ryot-io/contract/modules/ryotql/language";
import { jsonByteLength } from "@ryot-io/ts-utils/json";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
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

/** The bytes a value adds at this index of a JSON list, its comma included. */
const listedBytes = (value: unknown, index: number) => bytesOf(value) + (index === 0 ? 0 : 1);

const presentationSources = (result: RyotQLResult) =>
	result.type === "rows" ? result.presentations : undefined;

/** How many leading presentation sources the rows up to this one use, given the count before it. */
const sourcesThrough = (item: Readonly<Record<string, unknown>>, before: number) => {
	const presentation = item[ENTITY_PRESENTATION_FIELD];
	const source = isObjectRecord(presentation) ? presentation["source"] : undefined;
	return typeof source === "number" ? Math.max(before, source + 1) : before;
};

const withPage = <T extends RyotQLResult>(
	result: T,
	kept: number,
	sources: number,
	pageInfo: PageInfo,
): T => {
	const presentations = presentationSources(result);
	return {
		...result,
		pageInfo,
		items: result.items.slice(0, kept),
		...(presentations && { presentations: presentations.slice(0, sources) }),
	};
};

/**
 * Leading rows with their presentations, read a chunk at a time until the presented rows pass the
 * share, since the cut keeps only a leading page of them.
 */
export const presentLeadingRows = Effect.fnUntraced(function* <
	T extends Readonly<Record<string, unknown>>,
	E,
	R,
>(
	items: readonly T[],
	shareBytes: number | undefined,
	present: (
		chunk: readonly T[],
	) => Effect.Effect<readonly (null | EntityPresentationPayload)[], E, R>,
) {
	const payloads: (null | EntityPresentationPayload)[] = [];
	const attached = () => attachPresentations(items.slice(0, payloads.length), payloads);
	for (let offset = 0; offset < items.length; offset += PRESENTATION_CHUNK_ROWS) {
		if (offset > 0 && shareBytes !== undefined && bytesOf(attached()) > shareBytes) {
			break;
		}
		payloads.push(...(yield* present(items.slice(offset, offset + PRESENTATION_CHUNK_ROWS))));
	}
	return attached();
});

/**
 * The longest leading page of a query whose entry, with its cursor and the presentation sources its
 * rows use, fits `shareBytes`; without a share every row is kept. Fails when not even the first row,
 * or an empty page, fits.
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
	const sources = presentationSources(result) ?? [];
	if (shareBytes === undefined) {
		return withPage(
			result,
			total,
			sources.length,
			moreAfter
				? { ...pageInfo, hasMore: true, nextCursor: yield* uncut.cursorAt(total - 1) }
				: { ...pageInfo, hasMore: false, nextCursor: null },
		);
	}
	const rows: { readonly bytes: number; readonly sources: number }[] = [];
	let used = entryBytes(
		name,
		withPage(result, 0, 0, { ...pageInfo, hasMore: true, nextCursor: null }),
	);
	for (const item of result.items) {
		const before = rows.at(-1)?.sources ?? 0;
		const through = sourcesThrough(item, before);
		const bytes =
			listedBytes(item, rows.length) +
			sources
				.slice(before, through)
				.reduce((sum, source, index) => sum + listedBytes(source, before + index), 0);
		if (used + bytes > shareBytes) {
			break;
		}
		rows.push({ bytes, sources: through });
		used += bytes;
	}
	let kept = rows.length;
	const page = (info: PageInfo) => withPage(result, kept, rows[kept - 1]?.sources ?? 0, info);
	// `false` is one byte longer than the `true` measured above.
	if (kept === total && !moreAfter && used + 1 <= shareBytes) {
		return page({ ...pageInfo, hasMore: false, nextCursor: null });
	}
	while (kept > 0) {
		const nextCursor = yield* uncut.cursorAt(kept - 1);
		if (used + bytesOf(nextCursor) - bytesOf(null) <= shareBytes) {
			return page({ ...pageInfo, nextCursor, hasMore: true });
		}
		kept -= 1;
		used -= rows[kept]?.bytes ?? 0;
	}
	return yield* rowTooLarge(name, shareBytes);
});
