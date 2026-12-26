import { describe, expect } from "bun:test";

import type { PluginExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import type { LibrarySearchHit, LibrarySearchResult } from "@ryot-io/ryotql-recipes/saved-views";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Fiber, Result } from "effect";
import { TestClock } from "effect/testing";

import { hit, libraryTransport, searchResult, views } from "./fixtures.test-support";
import {
	COMMIT_BUDGET_MS,
	type LibraryCommit,
	type LibraryPage,
	loadLibraryPage,
	runLibrarySearch,
	SEARCH_DEBOUNCE_MS,
} from "./search";

describe("library search", () => {
	it.effect(
		"waits for the debounce, then commits every settled view at once",
		() =>
			Effect.gen(function* () {
				let queries = 0;
				const commits: LibraryCommit[] = [];
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "du",
						views: views(),
						searchRecords: Effect.succeed([]),
						onCommit: (commit) => commits.push(commit),
						execute: libraryTransport(() =>
							Effect.sync(() => {
								queries += 1;
								return searchResult(hit("Dusk"));
							}),
						),
					}),
				);

				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS - 1);
				expect(queries).toBe(0);
				yield* TestClock.adjust(1);
				yield* Fiber.join(fiber);

				expect(queries).toBe(2);
				expect(commits.map(({ complete, outcomes }) => [complete, outcomes.length])).toEqual([
					[true, 2],
				]);
			}),
		testTimeout,
	);

	it.effect(
		"commits settled views at the budget and appends late views below them",
		() =>
			Effect.gen(function* () {
				let calls = 0;
				const commits: LibraryCommit[] = [];
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "du",
						views: views(),
						searchRecords: Effect.succeed([]),
						onCommit: (commit) => commits.push(commit),
						execute: libraryTransport(() => {
							calls += 1;
							return calls === 1
								? Effect.sleep(COMMIT_BUDGET_MS * 2).pipe(Effect.as(searchResult(hit("Late"))))
								: Effect.succeed(searchResult(hit("Early")));
						}),
					}),
				);

				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS + COMMIT_BUDGET_MS - 1);
				expect(commits).toEqual([]);
				yield* TestClock.adjust(1);
				expect(
					commits.map(({ complete, outcomes }) => [complete, outcomes.map(({ view }) => view.id)]),
				).toEqual([[false, ["b"]]]);
				yield* TestClock.adjust(COMMIT_BUDGET_MS);
				yield* Fiber.join(fiber);

				expect(commits.at(-1)?.complete).toBe(true);
				expect(commits.at(-1)?.outcomes.map(({ view }) => view.id)).toEqual(["b", "a"]);
			}),
		testTimeout,
	);

	it.effect(
		"interrupts in-flight queries when the search is superseded",
		() =>
			Effect.gen(function* () {
				let interrupted = 0;
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "d",
						views: views(),
						onCommit: () => undefined,
						searchRecords: Effect.succeed([]),
						execute: libraryTransport(() =>
							Effect.never.pipe(
								Effect.onInterrupt(() =>
									Effect.sync(() => {
										interrupted += 1;
									}),
								),
							),
						),
					}),
				);
				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS);
				yield* Effect.yieldNow;
				yield* Fiber.interrupt(fiber);

				expect(interrupted).toBe(2);
			}),
		testTimeout,
	);

	it.effect(
		"looks for similar names only when nothing matches exactly",
		() =>
			Effect.gen(function* () {
				const found = Effect.fnUntraced(function* (exact: LibrarySearchResult) {
					const commits: LibraryCommit[] = [];
					const fiber = yield* Effect.forkChild(
						runLibrarySearch({
							query: "Dsuk",
							views: views(),
							searchRecords: Effect.succeed([]),
							onCommit: (commit) => commits.push(commit),
							execute: libraryTransport(() => Effect.succeed(exact), searchResult(hit("Dusk"))),
						}),
					);
					yield* TestClock.adjust(SEARCH_DEBOUNCE_MS);
					yield* Fiber.join(fiber);
					const last = commits.at(-1);
					expect(last?.complete).toBe(true);
					return last?.outcomes.flatMap(({ outcome }) =>
						Result.isSuccess(outcome) ? outcome.success.hits.map(({ name }) => name) : [],
					);
				});
				expect(yield* found(searchResult())).toEqual(["Dusk", "Dusk"]);
				expect(yield* found(searchResult(hit("Dsuk")))).toEqual(["Dsuk", "Dsuk"]);
			}),
		testTimeout,
	);

	it.effect(
		"asks for a view's count only when its page of hits is full",
		() =>
			Effect.gen(function* () {
				const counted: string[] = [];
				const commits: LibraryCommit[] = [];
				const full = Array.from({ length: 8 }, (_, index) => hit(`Dusk ${index}`));
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "du",
						views: views(),
						searchRecords: Effect.succeed([]),
						onCommit: (commit) => commits.push(commit),
						execute: (request) => {
							const slug =
								request.source.kind === "savedView" && request.source.reference.kind === "kernel"
									? request.source.reference.slug
									: "";
							if (request.source.kind === "savedView" && request.source.result === "count") {
								counted.push(slug);
							}
							return libraryTransport(() =>
								Effect.succeed(
									slug === "a" ? { total: 30, hits: full } : searchResult(hit("Fern")),
								),
							)(request);
						},
					}),
				);
				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS);
				yield* Fiber.join(fiber);

				expect(counted).toEqual(["a"]);
				expect(
					commits
						.at(-1)
						?.outcomes.map(({ outcome }) =>
							Result.isSuccess(outcome) ? outcome.success.total : undefined,
						),
				).toEqual([30, 1]);
			}),
		testTimeout,
	);

	it.effect(
		"reports a failing view without affecting the others",
		() =>
			Effect.gen(function* () {
				let calls = 0;
				const commits: LibraryCommit[] = [];
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "d",
						views: views(),
						searchRecords: Effect.succeed([]),
						onCommit: (commit) => commits.push(commit),
						execute: libraryTransport(() => {
							calls += 1;
							return calls === 1 ? Effect.fail("boom") : Effect.succeed(searchResult(hit("ok")));
						}),
					}),
				);
				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS);
				yield* Fiber.join(fiber);

				expect(commits.at(-1)?.outcomes.map(({ outcome }) => Result.isFailure(outcome))).toEqual([
					true,
					false,
				]);
			}),
		testTimeout,
	);
});

describe("library search records", () => {
	it.effect(
		"stays incomplete until late tracker records settle, then commits them",
		() =>
			Effect.gen(function* () {
				const commits: LibraryCommit[] = [];
				const fiber = yield* Effect.forkChild(
					runLibrarySearch({
						query: "du",
						views: views(),
						onCommit: (commit) => commits.push(commit),
						execute: libraryTransport(() => Effect.succeed(searchResult())),
						searchRecords: Effect.sleep(COMMIT_BUDGET_MS * 2).pipe(
							Effect.andThen(Effect.fail("boom")),
						),
					}),
				);
				yield* TestClock.adjust(SEARCH_DEBOUNCE_MS + COMMIT_BUDGET_MS);
				expect(commits.map(({ records, complete }) => [complete, records])).toEqual([
					[false, undefined],
				]);
				yield* TestClock.adjust(COMMIT_BUDGET_MS);
				yield* Fiber.join(fiber);

				expect(commits.at(-1)?.complete).toBe(true);
				expect(commits.at(-1)?.records).toEqual(Result.fail("failed"));
			}),
		testTimeout,
	);
});

const many = (prefix: string, count: number) =>
	Array.from({ length: count }, (_, index) => hit(`${prefix} ${index}`));
const names = (page: LibraryPage) => page.hits.map(({ hit: { name } }) => name);

/** A view's hits in pages the size the request asks for; `unreadable` views fail. */
const paged =
	(
		hits: Readonly<Record<string, readonly LibrarySearchHit[]>>,
		unreadable: ReadonlySet<string>,
		match = "librarySearch",
	) =>
	({ pages, source }: PluginExecutionRequest) => {
		const query = source.kind === "savedView" ? source.query : "";
		const view =
			source.kind === "savedView" && source.reference.kind === "kernel"
				? source.reference.slug
				: "";
		const page = pages?.[query];
		if (unreadable.has(view) || page?.limit === undefined) {
			return Effect.fail("boom");
		}
		const start = Number(page.after ?? 0);
		const end = start + page.limit;
		const found = query === match ? (hits[view] ?? []) : [];
		return Effect.succeed({
			data: {
				[query]: {
					type: "rows",
					items: found.slice(start, end),
					pageInfo: {
						limit: page.limit,
						hasMore: end < found.length,
						nextCursor: end < found.length ? String(end) : null,
					},
				},
			},
		});
	};

const load = (
	execute: ReturnType<typeof paged>,
	input: Partial<
		Pick<Parameters<typeof loadLibraryPage>[0], "query" | "cursors" | "excluding">
	> = {},
) =>
	loadLibraryPage({ execute, query: "a", cursors: null, excluding: [], views: views(), ...input });

describe("library pages", () => {
	it.effect(
		"fills a page past the excluded items and continues each view where it stopped",
		() =>
			Effect.gen(function* () {
				const execute = paged({ b: many("b", 3), a: many("a", 50) }, new Set());
				const first = yield* load(execute, {
					excluding: many("a", 30).map(({ entityId }) => entityId),
				});
				expect(names(first)).toEqual([
					...many("a", 50)
						.slice(30)
						.map(({ name }) => name),
					"b 0",
					"b 1",
					"b 2",
				]);
				expect(first.nextCursors).toBeNull();

				const open = yield* load(execute);
				expect(open.nextCursors).toEqual({ a: "20" });
				const second = yield* load(execute, { cursors: open.nextCursors });
				expect(names(second)[0]).toBe("a 20");
				expect(names(second)).toHaveLength(20);
			}),
		testTimeout,
	);

	it.effect(
		"finds a similar name past the excluded ones",
		() =>
			Effect.gen(function* () {
				const execute = paged({ a: many("dusk", 9) }, new Set(), "librarySimilar");
				const page = yield* load(execute, {
					query: "dsuk",
					excluding: many("dusk", 8).map(({ entityId }) => entityId),
				});
				expect(names(page)).toEqual(["dusk 8"]);
			}),
		testTimeout,
	);

	it.effect(
		"says a view couldn't be read and keeps what the others found",
		() =>
			Effect.gen(function* () {
				const page = yield* load(paged({ b: many("b", 1) }, new Set(["a"])));
				expect(page.failed).toBe(true);
				expect(names(page)).toEqual(["b 0"]);
			}),
		testTimeout,
	);
});
