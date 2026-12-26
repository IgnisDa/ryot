import type { TrackerMatches } from "@ryot-io/contract/modules/applications/trackers";
import type { PluginExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import { RyotClientError } from "@ryot-io/plugin-client-sdk";
import { decodeLibraryCount, decodeLibraryHits } from "@ryot-io/ryotql-recipes/library-search";
import type { LibrarySearchHit, LibrarySearchResult } from "@ryot-io/ryotql-recipes/saved-views";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Effect, Fiber, Result } from "effect";

import type { LibraryView } from "./views";

export const SEARCH_DEBOUNCE_MS = 120;
export const COMMIT_BUDGET_MS = 450;
const LIBRARY_HITS_PER_VIEW = 8;
/** How many hits of a view one page of the library picker holds. */
const LIBRARY_PAGE_HITS = 20;
/** Shorter queries share too few letter groups with a name to tell a misspelling from another word. */
const SIMILAR_QUERY_MIN = 4;
export type RecordMatch = (typeof TrackerMatches.Type)["matches"][number];

export type LibraryCommit = {
	readonly query: string;
	readonly complete: boolean;
	readonly records: undefined | RecordsOutcome;
	readonly outcomes: readonly { readonly view: LibraryView; readonly outcome: ViewOutcome }[];
};

type ViewOutcome = Result.Result<LibrarySearchResult, "failed">;
type RecordsOutcome = Result.Result<readonly RecordMatch[], "failed">;

type LibraryExecute<Failure> = (request: PluginExecutionRequest) => Effect.Effect<unknown, Failure>;

const readHits = <Failure>(
	view: LibraryView,
	query: string,
	execute: LibraryExecute<Failure>,
	input: {
		readonly limit: number;
		readonly after?: string | undefined;
		readonly match: "librarySearch" | "librarySimilar";
	},
) =>
	Effect.gen(function* () {
		const search = view.settings.controls?.search;
		if (search === undefined) {
			return yield* new RyotClientError({ reason: "invalid-input" });
		}
		const response = yield* execute({
			arguments: { [search]: query },
			source: { kind: "savedView", query: input.match, reference: view.reference },
			pages: {
				[input.match]: {
					limit: input.limit,
					...(input.after === undefined ? {} : { after: input.after }),
				},
			},
		});
		const page = decodeLibraryHits(
			response,
			input.match,
			view.settings.summary.subtitle?.displayKind ?? null,
		);
		return Result.isFailure(page)
			? yield* new RyotClientError({ reason: "malformed-result" })
			: page.success;
	});

const searchLibraryView = <Failure>(
	view: LibraryView,
	query: string,
	execute: LibraryExecute<Failure>,
): Effect.Effect<LibrarySearchResult, Failure | RyotClientError> =>
	Effect.gen(function* () {
		const search = view.settings.controls?.search;
		if (search === undefined) {
			return yield* new RyotClientError({ reason: "invalid-input" });
		}
		const { hits, nextCursor } = yield* readHits(view, query, execute, {
			match: "librarySearch",
			limit: LIBRARY_HITS_PER_VIEW,
		});
		if (nextCursor === null) {
			return { hits, total: hits.length };
		}
		const count = decodeLibraryCount(
			yield* execute({
				arguments: { [search]: query },
				source: {
					result: "count",
					kind: "savedView",
					query: "librarySearch",
					reference: view.reference,
				},
			}),
		);
		return Result.isFailure(count)
			? yield* new RyotClientError({ reason: "malformed-result" })
			: { hits, total: count.success };
	});

/** Items spelled much like the query, for when nothing matches it exactly. */
const searchSimilar = <Failure>(
	view: LibraryView,
	query: string,
	execute: LibraryExecute<Failure>,
): Effect.Effect<LibrarySearchResult, Failure | RyotClientError> =>
	view.similar
		? readHits(view, query, execute, {
				match: "librarySimilar",
				limit: LIBRARY_HITS_PER_VIEW,
			}).pipe(Effect.map(({ hits }) => ({ hits, total: hits.length })))
		: Effect.succeed({ hits: [], total: 0 });

const foundNothing = (
	outcomes: Iterable<ViewOutcome>,
	records: undefined | RecordsOutcome,
): boolean =>
	records !== undefined &&
	Result.isSuccess(records) &&
	records.success.length === 0 &&
	[...outcomes].every((outcome) => Result.isSuccess(outcome) && outcome.success.total === 0);

export const runLibrarySearch = <Failure>(input: {
	readonly query: string;
	readonly views: readonly LibraryView[];
	readonly execute: LibraryExecute<Failure>;
	readonly onCommit: (commit: LibraryCommit) => void;
	readonly searchRecords: Effect.Effect<readonly RecordMatch[], unknown>;
}) =>
	Effect.gen(function* () {
		yield* Effect.sleep(SEARCH_DEBOUNCE_MS);
		const settled = new Map<string, ViewOutcome>();
		const shown: LibraryView[] = [];
		let records: undefined | RecordsOutcome;
		let committed = false;
		let finished = false;
		const needsSimilar = () =>
			input.query.length >= SIMILAR_QUERY_MIN && foundNothing(settled.values(), records);
		const commit = () =>
			input.onCommit({
				records,
				query: input.query,
				complete:
					settled.size === input.views.length &&
					records !== undefined &&
					(finished || !needsSimilar()),
				outcomes: shown.flatMap((view) => {
					const outcome = settled.get(view.id);
					return outcome === undefined ? [] : [{ view, outcome }];
				}),
			});
		const searches = yield* Effect.forkChild(
			Effect.all(
				[
					input.searchRecords.pipe(
						Effect.match({
							onFailure: (): RecordsOutcome => Result.fail("failed"),
							onSuccess: (matches): RecordsOutcome => Result.succeed(matches),
						}),
						Effect.flatMap((outcome) =>
							Effect.sync(() => {
								records = outcome;
								if (committed) {
									commit();
								}
							}),
						),
					),
					Effect.forEach(
						input.views,
						(view) =>
							searchLibraryView(view, input.query, input.execute).pipe(
								Effect.match({
									onFailure: (): ViewOutcome => Result.fail("failed"),
									onSuccess: (result): ViewOutcome => Result.succeed(result),
								}),
								Effect.flatMap((outcome) =>
									Effect.sync(() => {
										settled.set(view.id, outcome);
										if (committed) {
											shown.push(view);
											commit();
										}
									}),
								),
							),
						{ discard: true, concurrency: "unbounded" },
					),
				],
				{ discard: true, concurrency: 2 },
			),
		);
		yield* Effect.race(Fiber.join(searches), Effect.sleep(COMMIT_BUDGET_MS));
		committed = true;
		shown.push(...input.views.filter(({ id }) => settled.has(id)));
		commit();
		yield* Fiber.join(searches);
		if (needsSimilar()) {
			yield* Effect.forEach(
				input.views,
				(view) =>
					searchSimilar(view, input.query, input.execute).pipe(
						Effect.map((result) => settled.set(view.id, Result.succeed(result))),
						Effect.ignore,
					),
				{ discard: true, concurrency: "unbounded" },
			);
			finished = true;
			commit();
		}
	});

export type FoundView = { readonly view: LibraryView; readonly result: LibrarySearchResult };

export const rankedHits = (found: readonly FoundView[], query: string) => {
	const exact = query.toLocaleLowerCase();
	return sortBy(
		found.flatMap(({ view, result }) => result.hits.map((hit) => ({ hit, view }))),
		[({ hit }) => hit.rank, ({ hit }) => hit.name.toLocaleLowerCase() !== exact],
	);
};

export type LibraryPage = {
	/** Whether a view couldn't be read; the hits are then those of the others. */
	readonly failed: boolean;
	readonly nextCursors: null | LibraryCursors;
	readonly hits: ReturnType<typeof rankedHits>;
};

/** Where each view that has more matches continues. */
type LibraryCursors = Readonly<Record<string, string | undefined>>;

/** One page of every view's matches, best first, holding none of the excluded entities. */
export const loadLibraryPage = <Failure>(input: {
	readonly query: string;
	readonly excluding: readonly string[];
	readonly views: readonly LibraryView[];
	readonly cursors: null | LibraryCursors;
	readonly execute: LibraryExecute<Failure>;
}): Effect.Effect<LibraryPage> =>
	Effect.gen(function* () {
		const { query, cursors, execute } = input;
		const excluded = new Set(input.excluding);
		const kept = (hits: readonly LibrarySearchHit[]) =>
			hits.filter(({ entityId }) => !excluded.has(entityId));
		const readView = Effect.fnUntraced(function* (view: LibraryView) {
			const hits: LibrarySearchHit[] = [];
			let matched = false;
			let after = cursors?.[view.id];
			do {
				const page = yield* readHits(view, query, execute, {
					after,
					match: "librarySearch",
					limit: LIBRARY_PAGE_HITS,
				});
				matched ||= page.hits.length > 0;
				hits.push(...kept(page.hits));
				after = page.nextCursor ?? undefined;
			} while (after !== undefined && hits.length < LIBRARY_PAGE_HITS);
			return { view, hits, after, matched };
		});
		const reads = yield* Effect.forEach(
			input.views.filter(({ id }) => cursors === null || cursors[id] !== undefined),
			(view) => Effect.result(readView(view)),
			{ concurrency: "unbounded" },
		);
		const read = reads.flatMap((result) => (Result.isSuccess(result) ? [result.success] : []));
		const failed = read.length < reads.length;
		const continuing = read.flatMap(({ view, after }) =>
			after === undefined ? [] : [[view.id, after] as const],
		);
		const nextCursors = continuing.length === 0 ? null : Object.fromEntries(continuing);
		const toPage = (found: readonly FoundView[], incomplete: boolean) => ({
			nextCursors,
			failed: incomplete,
			hits: rankedHits(found, query),
		});
		if (
			failed ||
			cursors !== null ||
			query.length < SIMILAR_QUERY_MIN ||
			read.some(({ matched }) => matched)
		) {
			return toPage(
				read.map(({ view, hits }) => ({ view, result: { hits, total: hits.length } })),
				failed,
			);
		}
		const similar = yield* Effect.forEach(
			input.views,
			(view) =>
				searchSimilar(view, query, execute).pipe(
					Effect.map((result) => ({ view, result: { ...result, hits: kept(result.hits) } })),
					Effect.result,
				),
			{ concurrency: "unbounded" },
		);
		const found = similar.flatMap((result) => (Result.isSuccess(result) ? [result.success] : []));
		return toPage(found, found.length < similar.length);
	});
