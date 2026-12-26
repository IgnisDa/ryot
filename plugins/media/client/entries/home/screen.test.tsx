import { afterEach, describe, expect } from "bun:test";

import type { PluginExecutionRequest } from "@ryot-io/contract/modules/ryotql/request";
import {
	type RyotClientAdapter,
	RyotClientError,
	type RyotNavigationTarget,
} from "@ryot-io/plugin-client-sdk";
import { usePageRefreshRequest } from "@ryot-io/plugin-client-sdk/react";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import { requireInlineDocument } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { getByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act } from "react";

import { flatRow, mediaIdentity, rows } from "../../../tests/client/home/fixtures";
import {
	clickRyotElement,
	flushRyotClient,
	localDateTime,
	mountRyotClient,
	requestQueryNames,
} from "../../../tests/client/test-support";
import { AddTitleMenu } from "../../home/add-title";
import { HomeBody } from "./screen";

const libraryCount = (count: number) => ({ type: "aggregate", items: [{ count }] });
const activityAggregates = new Set([
	"days",
	"figures",
	"reviews",
	"mediaTypes",
	"showTotals",
	"processing",
	"podcastTotals",
]);
const emptyActivityResult = (name: string) => {
	if (name === "processing") {
		return { type: "aggregate", items: [{ titles: 0, failed: 0, pending: 0, rebuilds: 0 }] };
	}
	if (name === "figures") {
		return { type: "aggregate", items: [{ minutes: 0, finished: 0, minutesMissing: 0 }] };
	}
	return name === "reviews"
		? { type: "aggregate", items: [{ reviews: 0 }] }
		: { items: [], type: "aggregate", pageInfo: { limit: 100, hasMore: false, nextCursor: null } };
};

const inProgressMovie = flatRow("movie-1", "Heat", "movie", {
	progressPercent: 40,
	latestActivityAt: "2026-09-24T10:00:00.000Z",
});

type Responses = Readonly<Record<string, unknown>>;

const homeAdapter = (input: {
	readonly settings?: Responses;
	readonly responses?: Responses;
	readonly gate: number | "error" | "pending";
}) => {
	const requested: string[][] = [];
	const requests: PluginExecutionRequest[] = [];
	const navigations: RyotNavigationTarget[] = [];
	const entityPicks: unknown[] = [];
	let userPreferenceReads = 0;
	let gate = input.gate;
	const adapter = {
		readUserSettings: () => Effect.succeed(input.settings ?? {}),
		navigate: (_mode, target) => {
			navigations.push(target);
		},
		watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
		pickEntity: (request) =>
			Effect.sync(() => entityPicks.push(request)).pipe(Effect.as({ kind: "cancelled" as const })),
		readAccount: () =>
			Effect.sync(() => {
				userPreferenceReads += 1;
				return {
					entitlements: ["pro"],
					preferences: { weekStart: 1, timeZone: "UTC", ratingScale: "hundred" },
				};
			}),
		query: (document) => {
			const names = requestQueryNames(document);
			requested.push(names);
			requests.push(document);
			if (names.includes("library")) {
				if (gate === "pending") {
					return Effect.never;
				}
				if (gate === "error") {
					return Effect.fail(new RyotClientError({ reason: "transport" }));
				}
				return Effect.succeed({ data: { library: libraryCount(gate) } });
			}
			return Effect.succeed({
				data: Object.fromEntries(
					names.map((name) => [
						name,
						input.responses?.[name] ??
							(activityAggregates.has(name) ? emptyActivityResult(name) : rows([])),
					]),
				),
			});
		},
	} satisfies Partial<RyotClientAdapter>;
	return {
		adapter,
		requests,
		requested,
		navigations,
		entityPicks,
		userPreferenceReads: () => userPreferenceReads,
		setGate: (next: typeof input.gate) => {
			gate = next;
		},
	};
};

function RefreshHome() {
	const refresh = usePageRefreshRequest();
	return <button onClick={refresh}>Refresh home</button>;
}

const mountHome = (adapter: Partial<RyotClientAdapter>) =>
	mountRyotClient(
		adapter,
		<>
			<RefreshHome />
			<HomeBody compact scrollRootRef={{ current: null }} />
		</>,
	);

const observers: RecordingIntersectionObserver[] = [];

class RecordingIntersectionObserver implements IntersectionObserver {
	readonly scrollMargin = "";
	readonly rootMargin: string;
	readonly targets = new Set<Element>();
	readonly root: null | Element | Document;
	readonly thresholds: readonly number[] = [];

	constructor(
		private readonly callback: IntersectionObserverCallback,
		options?: IntersectionObserverInit,
	) {
		this.root = options?.root ?? null;
		this.rootMargin = options?.rootMargin ?? "";
		observers.push(this);
	}

	takeRecords() {
		return [];
	}

	disconnect() {
		this.targets.clear();
	}

	observe(target: Element) {
		this.targets.add(target);
	}

	unobserve(target: Element) {
		this.targets.delete(target);
	}

	intersect() {
		this.callback(
			Array.from(this.targets, (target) => ({
				target,
				time: 0,
				rootBounds: null,
				intersectionRatio: 1,
				isIntersecting: true,
				intersectionRect: target.getBoundingClientRect(),
				boundingClientRect: target.getBoundingClientRect(),
			})),
			this,
		);
	}
}

const originalIntersectionObserver = globalThis.IntersectionObserver;

afterEach(() => {
	globalThis.IntersectionObserver = originalIntersectionObserver;
	observers.length = 0;
	document.body.innerHTML = "";
});

describe("home gate", () => {
	for (const gate of [1, "error"] as const) {
		it.live(
			`keeps discovery and activity available with empty eager subsets and count ${gate}`,
			() =>
				Effect.gen(function* () {
					globalThis.IntersectionObserver = RecordingIntersectionObserver;
					const home = homeAdapter({
						gate,
						responses: {
							figures: {
								type: "aggregate",
								items: [{ finished: 1, minutes: 116, minutesMissing: 0 }],
							},
							days: {
								items: [],
								type: "aggregate",
								pageInfo: { limit: 100, hasMore: false, nextCursor: null },
							},
							mediaTypes: {
								items: [],
								type: "aggregate",
								pageInfo: { limit: 100, hasMore: false, nextCursor: null },
							},
							trending: rows([
								{
									...mediaIdentity("arrival", "Arrival", "movie"),
									rank: 1,
									isInMediaLibrary: false,
									fetchedAt: "2026-09-24T10:00:00.000Z",
								},
							]),
						},
					});
					const view = mountHome(home.adapter);
					yield* Effect.promise(() => flushRyotClient());
					expect(observers).toHaveLength(3);
					expect(
						home.requested
							.filter((names) => !names.includes("library"))
							.map((names) => [...names].sort()),
					).toEqual([
						["flat", "podcast", "processing", "show"],
						["flat", "podcast", "processing", "show"],
						["anime", "podcastTotals", "podcasts", "releases", "showTotals", "shows"],
					]);
					expect(view.container.textContent).not.toContain("Start your media library");
					expect(view.container.textContent).not.toContain("Continue");
					expect(view.container.textContent).not.toContain("Upcoming");
					expect(view.container.textContent).not.toContain("Backlog");

					act(() => {
						for (const observer of observers) {
							observer.intersect();
						}
					});
					yield* Effect.promise(() =>
						waitFor(() => {
							expect(view.container.textContent).toContain("Arrival");
							expect(view.container.textContent).toContain("Your activity");
							expect(view.container.textContent).toContain("Finished");
						}),
					);
					expect(view.container.textContent).not.toContain("Start your media library");
					expect(view.container.querySelector('[role="alert"]')).toBeNull();
					view.unmount();
				}),
			testTimeout,
		);
	}

	it.live(
		"shows first run after a failed count recovers to zero with empty eager subsets",
		() =>
			Effect.gen(function* () {
				globalThis.IntersectionObserver = RecordingIntersectionObserver;
				const home = homeAdapter({ gate: "error" });
				const view = mountHome(home.adapter);
				yield* Effect.promise(() => flushRyotClient());
				expect(observers).toHaveLength(3);
				expect(view.container.textContent).not.toContain("Start your media library");

				home.setGate(0);
				clickRyotElement(getByRole(view.container, "button", { name: "Refresh home" }));
				yield* Effect.promise(() => view.advance(250));
				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Start your media library")),
				);
				expect(observers.every(({ targets }) => targets.size === 0)).toBe(true);
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"keeps populated rails when a previously nonzero count fails to refresh",
		() =>
			Effect.gen(function* () {
				const home = homeAdapter({ gate: 1, responses: { flat: rows([inProgressMovie]) } });
				const view = mountHome(home.adapter);
				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Heat")),
				);

				home.setGate("error");
				clickRyotElement(getByRole(view.container, "button", { name: "Refresh home" }));
				yield* Effect.promise(() => view.advance(250));
				yield* Effect.promise(() => flushRyotClient());
				expect(home.requested.filter((names) => names.includes("library"))).toHaveLength(2);
				expect(view.container.textContent).toContain("Heat");
				expect(view.container.textContent).not.toContain("Start your media library");
				expect(view.container.querySelector('[aria-label="Loading your media…"]')).toBeNull();
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"keeps populated rails available when another eager rail fails",
		() =>
			Effect.gen(function* () {
				globalThis.IntersectionObserver = RecordingIntersectionObserver;
				const home = homeAdapter({ gate: 1, responses: { flat: rows([inProgressMovie]) } });
				const view = mountHome({
					...home.adapter,
					query: (document) =>
						requestQueryNames(document).includes("anime")
							? Effect.fail(new RyotClientError({ reason: "transport" }))
							: home.adapter.query(document),
				});
				yield* Effect.promise(() =>
					waitFor(() => {
						expect(view.container.textContent).toContain("Heat");
						expect(getByRole(view.container, "alert")).toBeDefined();
					}),
				);
				expect(view.container.textContent).not.toContain("Start your media library");
				view.unmount();
			}),
		testTimeout,
	);
});

describe("home sections", () => {
	it.live(
		"windows Upcoming by the saved days-ahead setting",
		() =>
			Effect.gen(function* () {
				const home = homeAdapter({ gate: 1, settings: { upcomingDaysAhead: 3 } });
				const view = mountRyotClient(home.adapter, null);
				yield* Effect.promise(() =>
					view.setTime(
						DateTime.toEpochMillis(localDateTime({ day: 25, hour: 9, month: 9, year: 2026 })),
					),
				);
				view.rerender(<HomeBody compact scrollRootRef={{ current: null }} />);
				yield* Effect.promise(() => flushRyotClient());
				const upcoming = home.requests.find(
					(request) => "anime" in requireInlineDocument(request).queries,
				);
				expect(upcoming?.arguments).toMatchObject({ daysAhead: 3 });
				expect(upcoming?.arguments).not.toHaveProperty("today");
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"refreshes every section at local midnight",
		() =>
			Effect.gen(function* () {
				const home = homeAdapter({ gate: 1 });
				const view = mountRyotClient(home.adapter, null);
				yield* Effect.promise(() =>
					view.setTime(
						DateTime.toEpochMillis(
							localDateTime({ day: 25, hour: 23, month: 9, minute: 30, year: 2026 }),
						),
					),
				);
				view.rerender(<HomeBody compact scrollRootRef={{ current: null }} />);
				yield* Effect.promise(() => flushRyotClient());
				const continueRequests = () =>
					home.requested.filter((names) => names.includes("flat") && names.includes("show")).length;
				const beforeMidnight = continueRequests();

				yield* Effect.promise(() => view.advance("31 minutes"));
				yield* Effect.promise(() => flushRyotClient());

				expect(continueRequests()).toBeGreaterThan(beforeMidnight);
				view.unmount();
			}),
		testTimeout,
	);
});

describe("add title", () => {
	it("opens provider search for the chosen type", () => {
		const home = homeAdapter({ gate: 0 });
		const view = mountRyotClient(home.adapter, <AddTitleMenu variant="button" />);

		clickRyotElement(getByRole(view.container, "button", { name: "Add a title" }));
		clickRyotElement(getByRole(document.body, "menuitem", { name: "Comic book" }));
		expect(home.entityPicks).toEqual([
			{
				schema: { slug: "comic-book", owner: { kind: "plugin", pluginId: "media-owner" } },
				library: {
					librarySchemaSlug: "media-library",
					relationshipSlug: "in-media-library",
					entryActions: [
						{
							icon: "bookmark",
							eventSchemaSlug: "backlog",
							label: { namespace: "media-owner", key: "library.add-to-backlog" },
						},
						{
							icon: "check",
							eventSchemaSlug: "complete",
							label: { namespace: "media-owner", key: "library.mark-finished" },
						},
					],
				},
			},
		]);
		expect(document.body.querySelector('[role="menu"]')).toBeNull();
		view.unmount();
	});
});
