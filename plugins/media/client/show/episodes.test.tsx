import { afterEach, describe, expect } from "bun:test";

import { identityTupleKey } from "@ryot-io/contract/modules/plugins/references";
import type { RyotQLDocument } from "@ryot-io/contract/modules/ryotql/language";
import { type RyotClientAdapter, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { createTestDeviceStorage } from "@ryot-io/plugin-client-sdk/testing";
import { DateTime, Effect } from "@ryot-io/plugin-kit/effect";
import { bindTestRequest } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, getByRole, waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import { act } from "react";

import {
	type ActivityLogFake,
	activityLogQuery,
	choiceRow,
	contextTarget,
	seasonRow,
} from "../../tests/client/activity-log/fixtures";
import { rowsResult } from "../../tests/client/query-result-fixture";
import {
	decodeShowSeasonEpisodesResult,
	showEpisodeRow,
	showSeasonRow,
} from "../../tests/client/show/episodes-fixture";
import { flushRyotClient, localDateTime, mountRyotClient } from "../../tests/client/test-support";
import { holdsLiteral, readsTableAlias, rowsPagination } from "../../tests/ryotql-test-utils";
import { mediaActivityLogger } from "../media/activity-log/state";
import { ShowEpisodesTab } from "./episodes";
import type { ShowEpisode } from "./episodes-state";

const SHOW_LOGGER = mediaActivityLogger("show", { kind: "show", verb: "watch" });

const rows = (items: readonly Record<string, unknown>[]) =>
	rowsResult(items, { limit: 60, hasMore: false, nextCursor: null });

const specialsSeason = {
	...showSeasonRow,
	id: "season-0",
	seasonNumber: 0,
	episodeTotal: 2,
	watchedTotal: 0,
	name: "Specials",
	releaseDate: null,
	description: null,
};

const secondSeason = {
	...showSeasonRow,
	id: "season-2",
	seasonNumber: 2,
	episodeTotal: 3,
	watchedTotal: 0,
	name: "Season 2",
};

const secondEpisode = {
	...showEpisodeRow,
	id: "episode-2",
	episodeNumber: 2,
	state: "untracked",
	name: "Episode 2: The Interview",
};

const orderEpisodeRow = (number: number) => ({
	...showEpisodeRow,
	state: "untracked",
	episodeNumber: number,
	id: `episode-${number}`,
	name: `Episode ${number}`,
	externalId: `tmdb-${number}`,
	seasonNumber: number === 3 ? 2 : 1,
});

const orderEpisodeRows = Array.from({ length: 61 }, (_, index) => orderEpisodeRow(index + 1));

const dvdOrder = {
	type: "dvd",
	name: "DVD Order",
	description: null,
	externalId: "order-dvd",
	groups: [
		{ order: 1, name: "Volume 1", episodeExternalIds: ["tmdb-3", "tmdb-1"] },
		{ order: 2, name: "Volume 2", episodeExternalIds: ["tmdb-2"] },
	],
};

const absoluteOrder = {
	type: "absolute",
	description: null,
	name: "Absolute Order",
	externalId: "order-absolute",
	groups: [
		{
			order: 1,
			name: "All episodes",
			episodeExternalIds: orderEpisodeRows.map(({ externalId }) => externalId),
		},
	],
};

const showAdapter = (input: {
	readonly activity?: ActivityLogFake;
	readonly documents?: RyotQLDocument[];
	readonly seasons?: readonly Record<string, unknown>[];
	readonly episodeOrders?: readonly Record<string, unknown>[];
	readonly episodes?: (seasonId: string) => readonly Record<string, unknown>[];
}) => {
	const adapter: Partial<RyotClientAdapter> = {
		watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
		query: (request) => {
			const document = bindTestRequest(request);
			input.documents?.push(document);
			if (readsTableAlias(document, "logSeasonChoice")) {
				return Effect.succeed({
					data: {
						seasons: rows(
							Object.keys(input.activity?.seasons ?? {}).map((number) => seasonRow(Number(number))),
						),
					},
				});
			}
			if (
				input.activity !== undefined &&
				["logEntity", "choiceEpisode", "earlierEpisode"].some((alias) =>
					readsTableAlias(document, alias),
				)
			) {
				return activityLogQuery(input.activity)(request);
			}
			if (readsTableAlias(document, "orderGroupShow")) {
				return Effect.succeed({
					data: { coverage: rows([{ episodeTotal: 2, watchedTotal: 1, upcomingTotal: 0 }]) },
				});
			}
			if (readsTableAlias(document, "orderEpisode")) {
				return Effect.succeed({
					data: {
						episodes: rows(
							orderEpisodeRows.filter(({ externalId }) => holdsLiteral(document, externalId)),
						),
					},
				});
			}
			if (Object.hasOwn(document.queries, "episodes")) {
				const seasonId =
					["season-0", "season-2"].find((id) => holdsLiteral(document, id)) ?? "season-1";
				return Effect.succeed({
					data: { episodes: rows(input.episodes?.(seasonId) ?? [showEpisodeRow]) },
				});
			}
			const seasons = input.seasons ?? [showSeasonRow];
			const page = Number(rowsPagination(document, "seasons")?.after?.replace("seasons-", "") ?? 0);
			const nextOffset = (page + 1) * 40;
			const hasMore = nextOffset < seasons.length;
			return Effect.succeed({
				data: {
					seasons: rowsResult(seasons.slice(page * 40, nextOffset), {
						hasMore,
						limit: 40,
						nextCursor: hasMore ? `seasons-${page + 1}` : null,
					}),
					show: rows([
						{
							id: "show-1",
							restriction: null,
							schemaSlug: "show",
							name: "Adolescence",
							seasonTotal: seasons.length,
							episodeOrders: input.episodeOrders ?? null,
							lastSeasonNumber: seasons.at(-1)?.seasonNumber ?? null,
							translationStatus: { state: "idle", availability: "none" },
							populationStatus: { state: "succeeded", availability: "complete" },
							relatedPopulationStatus: { state: "succeeded", availability: "complete" },
						},
					]),
				},
			});
		},
	};
	return adapter;
};

const [summaryNextUp] = decodeShowSeasonEpisodesResult({ episodes: [secondEpisode] }).items;

const renderTab = (adapter: Partial<RyotClientAdapter>, nextUp: null | ShowEpisode = null) =>
	mountRyotClient(
		adapter,
		<ShowEpisodesTab
			compact
			safeAreaTop={0}
			entityId="show-1"
			logger={SHOW_LOGGER}
			summary={{ nextUp, isCustom: false }}
		/>,
	);

const STORAGE_ENTRY = identityTupleKey("media-owner", "episode-order:show-1");

const textOf = (container: HTMLElement, text: string) =>
	Array.from(container.querySelectorAll("*")).find((element) => element.textContent === text);

const radio = (container: HTMLElement, label: string) =>
	Array.from(container.querySelectorAll('[role="radio"]')).find(
		(element) => element.textContent === label,
	);

const radioLabels = (container: HTMLElement, group: string) =>
	Array.from(
		container.querySelectorAll(`[role="radiogroup"][aria-label="${group}"] [role="radio"]`),
	).map((element) => element.textContent);

const orderTrigger = (container: HTMLElement) =>
	getByRole(container, "combobox", { name: /^Episode order:/ });

const orderChoices = (container: HTMLElement) =>
	Effect.gen(function* () {
		yield* Effect.promise(() => click(orderTrigger(container)));
		const list = getByRole(document.body, "listbox", { name: "Episode order" });
		const labels = Array.from(list.querySelectorAll('[role="option"]')).map(
			(element) => element.textContent,
		);
		void act(() => fireEvent.keyDown(list, { key: "Escape" }));
		return labels;
	});

const selectOrder = (container: HTMLElement, label: string) =>
	Effect.gen(function* () {
		yield* Effect.promise(() => click(orderTrigger(container)));
		const option = getByRole(document.body, "option", { name: label });
		void act(() => fireEvent.pointerDown(option, { pointerType: "mouse" }));
		yield* Effect.promise(() => click(option));
	});

const click = (element: Element | undefined) => {
	if (element === undefined) {
		throw new Error("Expected an element to click");
	}
	fireEvent.click(element);
	return flushRyotClient();
};

const episodeNames = (container: HTMLElement) =>
	Array.from(container.querySelectorAll('button[aria-label^="Open "]')).map((element) =>
		element.getAttribute("aria-label"),
	);

afterEach(() => {
	document.body.innerHTML = "";
});

describe("show season browser", () => {
	it.live(
		"pages beyond forty seasons and selects the final season without changing aggregate totals",
		() =>
			Effect.gen(function* () {
				const documents: RyotQLDocument[] = [];
				const view = renderTab(
					showAdapter({
						documents,
						seasons: Array.from({ length: 85 }, (_, index) => ({
							...showSeasonRow,
							seasonNumber: index + 1,
							id: `season-${index + 1}`,
							name: `Season ${index + 1}`,
						})),
					}),
				);
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(radioLabels(view.container, "Season")).toHaveLength(40)),
				);
				expect(view.container.textContent).toContain("85 seasons");
				for (const count of [80, 85]) {
					yield* Effect.promise(() =>
						click(getByRole(view.container, "button", { name: "Load more seasons" })),
					);
					yield* Effect.promise(() =>
						waitFor(() => expect(radioLabels(view.container, "Season")).toHaveLength(count)),
					);
					expect(view.container.textContent).toContain("85 seasons");
				}
				yield* Effect.promise(() => click(radio(view.container, "Season 85")));
				yield* Effect.promise(() =>
					waitFor(() => {
						const last = documents.at(-1);
						expect(last !== undefined && holdsLiteral(last, "season-85")).toBe(true);
					}),
				);
				expect(
					getByRole(view.container, "radio", { name: "Season 85" }).getAttribute("aria-checked"),
				).toBe("true");
				expect(
					documents.filter((document) => readsTableAlias(document, "coverageSeason")),
				).toHaveLength(0);
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"uses a two-line plain season preview without exposing spoilers or markup",
		() =>
			Effect.gen(function* () {
				const view = renderTab(
					showAdapter({
						seasons: [
							{
								...showSeasonRow,
								description:
									"**Season** *preview* [source](https://example.test). :spoiler[Hidden ending]\n\n:::spoiler\nHidden block\n:::\n\n<div>raw tags</div>",
							},
						],
					}),
				);
				try {
					yield* Effect.promise(() => flushRyotClient());
					yield* Effect.promise(() =>
						waitFor(() =>
							expect(view.container.querySelector(".line-clamp-2")?.textContent).toBe(
								"Season preview source.",
							),
						),
					);
					expect(
						view.container.querySelector(".line-clamp-2")?.classList.contains("text-label"),
					).toBe(true);
					expect(view.container.textContent).not.toContain("Hidden ending");
					expect(view.container.textContent).not.toContain("Hidden block");
					expect(view.container.textContent).not.toContain("raw tags");
					expect(view.container.querySelector("details")).toBeNull();
				} finally {
					view.unmount();
				}
			}),
		testTimeout,
	);
	it.live(
		"heads the season with the counts the season query reports, not the loaded page",
		() =>
			Effect.gen(function* () {
				const view = renderTab(
					showAdapter({
						seasons: [{ ...showSeasonRow, episodeTotal: 6, watchedTotal: 2, upcomingTotal: 3 }],
					}),
				);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Season 1")),
				);
				expect(textOf(view.container, "Released Mar 13, 2025")).not.toBeUndefined();
				expect(textOf(view.container, "2 of 6 complete, 3 upcoming")).not.toBeUndefined();
				expect(view.container.textContent).toContain("The complete limited series.");
				expect(view.container.textContent).toContain("Episode 1: The Arrest");
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"selects seasons from the season list and keeps specials last",
		() =>
			Effect.gen(function* () {
				const view = renderTab(
					showAdapter({
						seasons: [specialsSeason, showSeasonRow, secondSeason],
						episodes: (seasonId) =>
							seasonId === "season-2"
								? [{ ...showEpisodeRow, id: "episode-3", name: "Episode 1: Aftermath" }]
								: [showEpisodeRow],
					}),
				);
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Episode 1: The Arrest")),
				);

				expect(
					Array.from(view.container.querySelectorAll('[role="radio"]')).map(
						(element) => element.textContent,
					),
				).toEqual(["Season 1", "Season 2", "Specials"]);
				expect(radio(view.container, "Season 1")?.getAttribute("aria-checked")).toBe("true");

				const seasonTwo = radio(view.container, "Season 2");
				if (seasonTwo === undefined) {
					throw new Error("Expected the Season 2 radio");
				}
				fireEvent.click(seasonTwo);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Episode 1: Aftermath")),
				);
				expect(radio(view.container, "Season 2")?.getAttribute("aria-checked")).toBe("true");
				expect(view.container.textContent).not.toContain("Episode 1: The Arrest");
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"leads only the season that holds the summary's next up with it",
		() =>
			Effect.gen(function* () {
				const view = renderTab(
					showAdapter({
						seasons: [specialsSeason, showSeasonRow],
						episodes: (seasonId) =>
							seasonId === "season-0"
								? [{ ...showEpisodeRow, id: "special-1", seasonNumber: 0, state: "untracked" }]
								: [showEpisodeRow],
					}),
					summaryNextUp,
				);
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Next up")),
				);

				expect(textOf(view.container, "S1 · E2")).not.toBeUndefined();

				const specials = radio(view.container, "Specials");
				if (specials === undefined) {
					throw new Error("Expected the Specials radio");
				}
				fireEvent.click(specials);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).not.toContain("Next up")),
				);
				expect(view.container.textContent).not.toContain("Released");
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"keeps a show with only specials readable and without a selector",
		() =>
			Effect.gen(function* () {
				const view = renderTab(
					showAdapter({
						seasons: [specialsSeason],
						episodes: () => [{ ...showEpisodeRow, id: "special-1", seasonNumber: 0 }],
					}),
				);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Specials")),
				);
				expect(view.container.querySelector('[role="radio"]')).toBeNull();
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"explains a show that has no seasons at all",
		() =>
			Effect.gen(function* () {
				const view = renderTab(showAdapter({ seasons: [] }));
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("No episodes yet")),
				);
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"offers a retry when the seasons query fails",
		() =>
			Effect.gen(function* () {
				const view = mountRyotClient(
					{
						query: () => Effect.fail(new RyotClientError({ reason: "transport" })),
						watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
					},
					<ShowEpisodesTab
						compact
						safeAreaTop={0}
						entityId="show-1"
						summary={undefined}
						logger={SHOW_LOGGER}
					/>,
				);
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Couldn't load episodes")),
				);
				expect(
					Array.from(view.container.querySelectorAll("button")).some(
						(button) => button.textContent === "Try again",
					),
				).toBe(true);
				view.unmount();
			}),
		testTimeout,
	);
});

describe("show episode orders", () => {
	it.live(
		"hides the order picker when the show has no episode orders",
		() =>
			Effect.gen(function* () {
				const view = renderTab(showAdapter({}));
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Episode 1: The Arrest")),
				);
				expect(view.container.querySelector('[aria-label^="Episode order"]')).toBeNull();
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"restores the stored order before querying the seasons",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage([[STORAGE_ENTRY, "order-dvd"]]);
				const pending: (() => void)[] = [];
				const documents: RyotQLDocument[] = [];
				const view = renderTab({
					...showAdapter({ documents, episodeOrders: [dvdOrder] }),
					accessDeviceStorage: (request) =>
						Effect.callback<unknown, RyotClientError>((resume) => {
							pending.push(() => resume(storage.accessDeviceStorage(request)));
						}),
				});
				yield* Effect.promise(() => flushRyotClient());

				expect(view.container.textContent).toContain("Restoring your episode order.");
				expect(documents).toEqual([]);

				pending.forEach((resume) => resume());
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Episode 1")),
				);
				expect(orderTrigger(view.container).getAttribute("aria-label")).toBe(
					"Episode order: DVD Order",
				);
				expect(radioLabels(view.container, "Episode group")).toEqual(["Volume 1", "Volume 2"]);
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"shows the picked order's groups with episodes in the group's order",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage();
				const view = renderTab({
					...showAdapter({ episodeOrders: [dvdOrder, absoluteOrder] }),
					accessDeviceStorage: storage.accessDeviceStorage,
				});
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Episode 1: The Arrest")),
				);

				expect(yield* orderChoices(view.container)).toEqual([
					"Aired order",
					"DVD Order",
					"Absolute Order",
				]);
				expect(orderTrigger(view.container).getAttribute("aria-label")).toBe(
					"Episode order: Aired order",
				);

				yield* selectOrder(view.container, "DVD Order");

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(episodeNames(view.container)).toEqual(["Open Episode 3", "Open Episode 1"]),
					),
				);
				expect(storage.entries.get(STORAGE_ENTRY)).toBe("order-dvd");
				expect(view.container.querySelector('[aria-label="Season"]')).toBeNull();
				expect(textOf(view.container, "Volume 1")).not.toBeUndefined();
				expect(textOf(view.container, "S2 · E3")).not.toBeUndefined();
				expect(textOf(view.container, "1 of 2 complete")).not.toBeUndefined();

				yield* Effect.promise(() => click(radio(view.container, "Volume 2")));

				yield* Effect.promise(() =>
					waitFor(() => expect(episodeNames(view.container)).toEqual(["Open Episode 2"])),
				);
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"leaves next up to aired order and forgets the order when aired order is picked",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage([[STORAGE_ENTRY, "order-dvd"]]);
				const view = renderTab(
					{
						...showAdapter({ episodeOrders: [dvdOrder] }),
						accessDeviceStorage: storage.accessDeviceStorage,
					},
					summaryNextUp,
				);
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Episode 3")),
				);

				expect(view.container.textContent).not.toContain("Next up");

				yield* selectOrder(view.container, "Aired order");

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Next up")),
				);
				expect(storage.entries.has(STORAGE_ENTRY)).toBe(false);
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"shows aired order for a stored order the show no longer offers until another is picked",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage([[STORAGE_ENTRY, "order-gone"]]);
				const view = renderTab({
					...showAdapter({ episodeOrders: [dvdOrder] }),
					accessDeviceStorage: storage.accessDeviceStorage,
				});
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(view.container.textContent).toContain("Episode 1: The Arrest")),
				);
				expect(orderTrigger(view.container).getAttribute("aria-label")).toBe(
					"Episode order: Aired order",
				);
				expect(storage.entries.get(STORAGE_ENTRY)).toBe("order-gone");

				yield* selectOrder(view.container, "DVD Order");

				yield* Effect.promise(() =>
					waitFor(() => expect(storage.entries.get(STORAGE_ENTRY)).toBe("order-dvd")),
				);
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"loads more of a group past one page of episode ids",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage([[STORAGE_ENTRY, "order-absolute"]]);
				const view = renderTab({
					...showAdapter({ episodeOrders: [absoluteOrder] }),
					accessDeviceStorage: storage.accessDeviceStorage,
				});
				yield* Effect.promise(() => flushRyotClient());

				yield* Effect.promise(() =>
					waitFor(() => expect(episodeNames(view.container)).toHaveLength(60)),
				);
				expect(view.container.textContent).not.toContain("Episode 61");

				yield* Effect.promise(() =>
					click(
						Array.from(view.container.querySelectorAll("button")).find(
							(button) => button.textContent === "Load more",
						),
					),
				);

				yield* Effect.promise(() =>
					waitFor(() => expect(episodeNames(view.container)).toHaveLength(61)),
				);
				expect(episodeNames(view.container).at(-1)).toBe("Open Episode 61");
				view.unmount();
			}),
		testTimeout,
	);
});

const NOW = DateTime.toEpochMillis(localDateTime({ day: 20, hour: 9, month: 10, year: 2026 }));

const loggingActivity = (overrides: Partial<ActivityLogFake> = {}): ActivityLogFake => ({
	earlier: {},
	target: contextTarget({
		schemaSlug: "show",
		name: "Adolescence",
		seasons: { items: [seasonRow(1), seasonRow(2)], pageInfo: { limit: 100, hasMore: false } },
		showNextUp: {
			pageInfo: { limit: 1, hasMore: false },
			items: [{ id: "s1e1", name: "One", seasonNumber: 1, episodeNumber: 1 }],
		},
	}),
	...overrides,
});

describe("show episode logging", () => {
	it.live(
		"opens the log sheet on the season of a season episode",
		() =>
			Effect.gen(function* () {
				const view = renderTab(
					showAdapter({
						seasons: [showSeasonRow, secondSeason],
						activity: loggingActivity({ seasons: { 2: [[choiceRow(2, 1), choiceRow(2, 2)]] } }),
						episodes: () => [
							{
								...showEpisodeRow,
								id: "s2e2",
								seasonNumber: 2,
								episodeNumber: 2,
								state: "untracked",
								name: "Episode 2: The Interview",
							},
						],
					}),
				);
				yield* Effect.promise(() => view.setTime(NOW));
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() => expect(radio(view.container, "Season 2")).toBeDefined()),
				);
				yield* Effect.promise(() => click(radio(view.container, "Season 2")));
				yield* Effect.promise(() =>
					waitFor(() =>
						fireEvent.click(
							getByRole(view.container, "button", { name: "Open Episode 2: The Interview" }),
						),
					),
				);
				const details = getByRole(document.body, "dialog", { name: "Episode 2: The Interview" });
				fireEvent.click(getByRole(details, "button", { name: "Log with details…" }));
				const sheet = yield* Effect.promise(() =>
					waitFor(() => {
						const found = getByRole(document.body, "dialog", { name: "Log activity" });
						getByRole(found, "combobox", { name: "Season: Season 2" });
						return found;
					}),
				);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							getByRole(sheet, "radio", { name: "S2 · E2" }).getAttribute("aria-checked"),
						).toBe("true"),
					),
				);
				view.unmount();
			}),
		testTimeout,
	);

	it.live(
		"opens the log sheet on the season of a custom-order episode",
		() =>
			Effect.gen(function* () {
				const storage = createTestDeviceStorage([[STORAGE_ENTRY, "order-dvd"]]);
				const view = renderTab({
					...showAdapter({
						episodeOrders: [dvdOrder],
						seasons: [showSeasonRow, secondSeason],
						activity: loggingActivity({
							seasons: { 2: [[{ ...choiceRow(2, 3), id: "episode-3" }]] },
						}),
					}),
					accessDeviceStorage: storage.accessDeviceStorage,
				});
				yield* Effect.promise(() => view.setTime(NOW));
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() =>
					waitFor(() =>
						fireEvent.click(getByRole(view.container, "button", { name: "Open Episode 3" })),
					),
				);
				const details = getByRole(document.body, "dialog", { name: "Episode 3" });
				fireEvent.click(getByRole(details, "button", { name: "Log with details…" }));
				const sheet = yield* Effect.promise(() =>
					waitFor(() => {
						const found = getByRole(document.body, "dialog", { name: "Log activity" });
						getByRole(found, "combobox", { name: "Season: Season 2" });
						return found;
					}),
				);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(
							getByRole(sheet, "radio", { name: "S2 · E3" }).getAttribute("aria-checked"),
						).toBe("true"),
					),
				);
				view.unmount();
			}),
		testTimeout,
	);
});
