import { afterEach, describe, expect, test } from "bun:test";

import { type RyotClientAdapter, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { ManagedAssetProvider } from "@ryot-io/plugin-client-sdk/react";
import { Effect, Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import {
	fireEvent,
	getAllByRole,
	getByRole,
	getByText,
	queryByRole,
	waitFor,
} from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import {
	decodeFlatActivity,
	emptyFlatActivity,
	flatCollectionAddedEventRow,
	flatProgressEventRow,
	repeatedFlatActivity,
} from "../../tests/client/flat-media/activity-fixture";
import {
	decodeFlatOverview,
	fixtureOverviewRecipe,
	FLAT_OVERVIEW_INPUT,
	flatCompanyRow,
	flatGroupMemberRow,
	flatGroupRow,
	flatOverviewData,
	flatPersonRow,
	flatRecommendationRow,
} from "../../tests/client/flat-media/overview-fixture";
import {
	flatFixtureRecipes,
	flatUngroupedFixtureRecipes,
} from "../../tests/client/flat-media/recipes";
import {
	fixtureSchema,
	railedFixtureSchema,
	ungroupedFixtureSchema,
} from "../../tests/client/flat-media/schema-fixture";
import {
	fixtureSummaryRecipe,
	FLAT_SUMMARY_INPUT,
	flatSummaryRow,
} from "../../tests/client/flat-media/summary-fixture";
import { declaresEntityWatch } from "../../tests/client/interest-fixture";
import {
	malformedQueryResult,
	pendingQueryResult,
	readyQueryResult,
	rowsResult,
	transportErrorQueryResult,
} from "../../tests/client/query-result-fixture";
import { decodeMediaSummaryResult } from "../../tests/client/summary-fixture";
import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
import { testMediaText } from "../../tests/client/test-text";
import { mapMediaOverview } from "./overview-state";

const noopAdapter = { query: () => Effect.succeed({}) };

const resolvingAdapter: Partial<RyotClientAdapter> = {
	query: () => Effect.succeed({}),
	resolveAssets: (assets) =>
		Effect.succeed(
			assets.map((asset) => ({
				asset,
				url: `https://cdn.test/${asset.type}-${asset.key}`,
				expiresAt: new Date(Date.now() + 3600000).toISOString(),
			})),
		),
};

const UNLINKED_CREATORS = [
	{ roleCode: "author", name: "Ann Author" },
	{ name: "Pan Press", roleCode: "publisher" },
];

const overviewOf = (input: Parameters<typeof decodeFlatOverview>[1] = {}) =>
	decodeFlatOverview(fixtureOverviewRecipe, input);

const readyState = (overrides: Record<string, unknown> = {}) =>
	fixtureSchema.mapSummary(
		readyQueryResult(
			decodeMediaSummaryResult(fixtureSummaryRecipe, {
				requested: [{ schemaSlug: "fixture" }],
				summary: [{ ...flatSummaryRow, ...overrides }],
			}),
		),
	);

type SummaryState = ReturnType<typeof readyState>;

const ungroupedReadyState = () =>
	ungroupedFixtureSchema.mapSummary(
		readyQueryResult(
			decodeMediaSummaryResult(
				bindRecipe(
					flatUngroupedFixtureRecipes.summaryRecipe({ reference: FLAT_SUMMARY_INPUT.reference }),
					{ entityId: FLAT_SUMMARY_INPUT.entityId },
				),
				{
					requested: [{ schemaSlug: "ungrouped" }],
					summary: [{ ...flatSummaryRow, schemaSlug: "ungrouped" }],
				},
			),
		),
	);

const renderBody = (
	state: SummaryState,
	options: {
		readonly refresh?: () => void;
		readonly adapter?: Partial<RyotClientAdapter>;
		readonly overview?: ReturnType<typeof overviewOf>;
	} = {},
) =>
	mountRyotClient(
		options.adapter ?? noopAdapter,
		<fixtureSchema.ScreenBody
			compact
			state={state}
			safeAreaTop={0}
			settled={undefined}
			refreshOverview={() => undefined}
			refresh={options.refresh ?? (() => undefined)}
			overview={mapMediaOverview(readyQueryResult(options.overview ?? overviewOf()))}
			panels={{
				activity: (
					<fixtureSchema.Activity
						compact
						entityId="media-1"
						refresh={() => undefined}
						state={fixtureSchema.mapActivity(readyQueryResult(decodeFlatActivity()))}
					/>
				),
			}}
		/>,
	);

const renderActivity = (state: Parameters<typeof fixtureSchema.Activity>[0]["state"]) =>
	mountRyotClient(
		noopAdapter,
		<fixtureSchema.Activity compact state={state} entityId="media-1" refresh={() => undefined} />,
	);

const presentationData = (overrides: Record<string, unknown> = {}) => {
	const decoded = flatFixtureRecipes.presentationSource.decode({
		id: "media-1",
		publishDate: null,
		publishYear: 1999,
		restriction: null,
		name: "Fight Club",
		progressPercent: 42,
		state: "in_progress",
		schemaSlug: "fixture",
		productionStatus: "Released",
		translationStatus: { state: "idle", availability: "none" },
		image: { type: "remote", url: "https://images.test/fc.jpg" },
		populationStatus: { state: "succeeded", availability: "complete" },
		relatedPopulationStatus: { state: "succeeded", availability: "complete" },
		...overrides,
	});
	if (decoded._tag === "Failure") {
		throw new Error("Expected decoded presentation data");
	}
	return { ...decoded.success, batchAssets: [] };
};

const refreshItem = (container: HTMLElement, name: string) => {
	if (queryByRole(document.body, "menu") === null) {
		clickRyotElement(getByRole(container, "button", { name: "More actions" }));
	}
	return getByRole(document.body, "menuitem", { name });
};

const closeMenus = () => {
	const menu = queryByRole(document.body, "menu");
	if (menu !== null) {
		fireEvent.keyDown(menu, { key: "Escape" });
	}
};

const tab = (container: HTMLElement, label: string) => {
	const found = Array.from(container.querySelectorAll('[role="tab"]')).find(
		(element) => element.textContent === label,
	);
	if (found === undefined) {
		throw new Error(`Expected a ${label} tab`);
	}
	return found;
};

afterEach(() => {
	document.body.innerHTML = "";
});

describe("flat media detail screen", () => {
	it.live(
		"refreshes successful provider data and resends the same request after a transport failure",
		() =>
			Effect.gen(function* () {
				const requests: unknown[] = [];
				const { unmount, container } = renderBody(
					readyState({ providerCheckedAt: "2026-10-26T00:00:00.000Z" }),
					{
						adapter: {
							...noopAdapter,
							requestEnrichment: (request) =>
								Effect.gen(function* () {
									requests.push(request);
									if (requests.length === 1) {
										return yield* new RyotClientError({ reason: "transport" });
									}
									return { enrichmentRequestId: "refresh-job" };
								}),
						},
					},
				);
				const refresh = refreshItem(container, "Refresh details");
				expect(refresh.getAttribute("title")).toContain("Last checked");
				clickRyotElement(refresh);
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(getByRole(container, "alert").textContent).toContain("Couldn't refresh"),
					),
				);
				clickRyotElement(refreshItem(container, "Refresh details"));
				yield* Effect.promise(() => waitFor(() => expect(requests).toHaveLength(2)));
				expect(requests[0]).toEqual({
					action: "refresh",
					entityId: "media-1",
					pluginId: "media-owner",
					operation: "population",
				});
				expect(requests[1]).toEqual(requests[0]);
				unmount();
			}),
		testTimeout,
	);

	it("shows queued, running and retrying work as one refreshing state without hiding saved data", () => {
		for (const state of ["queued", "running", "retrying"]) {
			const { unmount, container } = renderBody(
				readyState({ relatedPopulationStatus: { state, availability: "complete" } }),
			);
			expect(refreshItem(container, "Refreshing…").hasAttribute("data-disabled")).toBe(true);
			closeMenus();
			expect(container.textContent).toContain("Fight Club");
			unmount();
		}
	});

	it("does not offer provider refresh for custom entries or provider children", () => {
		const { unmount, container } = renderBody(
			readyState({ relatedPopulationStatus: { state: "idle", availability: "none" } }),
		);
		clickRyotElement(getByRole(container, "button", { name: "More actions" }));
		expect(queryByRole(document.body, "menuitem", { name: "Refresh details" })).toBeNull();
		closeMenus();
		unmount();
	});
	it("offers exactly the overview and activity tabs", () => {
		const { unmount, container } = renderBody(readyState());

		expect(
			Array.from(container.querySelectorAll('[role="tab"]')).map(({ textContent }) => textContent),
		).toEqual(["Overview", "Activity"]);
		unmount();
	});

	it("names the type, provider, release year and genres in the identity line", () => {
		const { unmount, container } = renderBody(readyState());

		expect(container.textContent).toContain("Fixture");
		expect(container.textContent).toContain("TMDB");
		expect(container.textContent).toContain("1999");
		expect(container.textContent).toContain("Drama");
		unmount();
	});

	it("frames the descriptor's facts with the rating first and production status last", () => {
		const rated = renderBody(readyState());
		const text = rated.container.textContent;
		expect(text.indexOf("TMDB rating")).toBeGreaterThanOrEqual(0);
		expect(text.indexOf("TMDB rating")).toBeLessThan(text.indexOf("Fixture count"));
		expect(text.indexOf("Fixture count")).toBeLessThan(text.indexOf("Production status"));
		rated.unmount();

		const unrated = renderBody(readyState({ providerRating: null, productionStatus: null }));
		expect(unrated.container.textContent).toContain("Fixture count");
		expect(unrated.container.textContent).not.toContain("TMDB rating");
		expect(unrated.container.textContent).not.toContain("Production status");
		unrated.unmount();
	});

	it("shows the flat lifecycle label on the status rail", () => {
		const { unmount, container } = renderBody(readyState());

		expect(container.textContent).toContain("Completed");
		unmount();
	});

	it("labels every tracked flat lifecycle state", () => {
		expect<readonly (string | undefined)[]>(
			(["untracked", "backlog", "in_progress", "on_hold", "dropped", "complete"] as const).map(
				(state) => fixtureSchema.lifecycleLabel(testMediaText, { state }),
			),
		).toEqual([undefined, "Backlog", "In progress", "On hold", "Dropped", "Completed"]);
	});

	it("renders the status rail progress bar only while the item is in progress", () => {
		const complete = renderBody(readyState({ progressPercent: 40 }));
		expect(complete.container.querySelector(".bg-success.rounded-pill")).toBeNull();
		complete.unmount();

		const unknown = renderBody(readyState({ state: "in_progress", progressPercent: null }));
		expect(unknown.container.querySelector(".bg-success.rounded-pill")).toBeNull();
		unknown.unmount();

		const inProgress = renderBody(readyState({ progressPercent: 40, state: "in_progress" }));
		const bar = inProgress.container.querySelector<HTMLElement>(".bg-success.rounded-pill");
		expect(bar?.style.width).toBe("40%");
		inProgress.unmount();
	});

	it.live(
		"switches to the activity tab on demand",
		() =>
			Effect.gen(function* () {
				const { unmount, container } = renderBody(readyState());

				const selected = tab(container, "Activity");
				fireEvent.click(selected);

				yield* Effect.promise(() =>
					waitFor(() => expect(selected.getAttribute("aria-selected")).toBe("true")),
				);
				expect(container.querySelector('[aria-label="Item record"]')).not.toBeNull();
				expect(container.textContent).toContain(`${flatProgressEventRow.progressPercent}% through`);
				expect(container.textContent).not.toContain("People");
				unmount();
			}),
		testTimeout,
	);

	it.live(
		"reports a failed population and asks the kernel to retry it",
		() =>
			Effect.gen(function* () {
				const retries: unknown[] = [];
				const { unmount, container } = renderBody(
					readyState({ populationStatus: { state: "failed", availability: "missing" } }),
					{
						adapter: {
							...noopAdapter,
							requestEnrichment: (request) =>
								Effect.sync(() => {
									retries.push(request);
									return { enrichmentRequestId: "enrichment-job" };
								}),
						},
					},
				);

				expect(getByText(container, "Couldn't load details from TMDB.")).toBeDefined();
				clickRyotElement(getByRole(container, "button", { name: "Try again" }));

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(retries).toEqual([
							{
								action: "retry",
								entityId: "media-1",
								pluginId: "media-owner",
								operation: "population",
							},
						]),
					),
				);
				unmount();
			}),
		testTimeout,
	);

	it.live(
		"keeps canonical text on translation failure and forwards a translation retry",
		() =>
			Effect.gen(function* () {
				const retries: unknown[] = [];
				const { unmount, container } = renderBody(
					readyState({ translationStatus: { state: "failed", availability: "missing" } }),
					{
						adapter: {
							...noopAdapter,
							requestEnrichment: (request) =>
								Effect.sync(() => {
									retries.push(request);
									return { enrichmentRequestId: "enrichment-job" };
								}),
						},
					},
				);
				expect(container.textContent).toContain("Translation failed. Showing available text.");
				expect(container.textContent).toContain(flatSummaryRow.name);
				expect(container.textContent).not.toContain("Translating…");
				clickRyotElement(getByRole(container, "button", { name: "Try again" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(retries).toEqual([
							{
								action: "retry",
								entityId: "media-1",
								pluginId: "media-owner",
								operation: "translation",
							},
						]),
					),
				);
				unmount();
			}),
		testTimeout,
	);

	it("shows no population failure while the details are ready or pending", () => {
		for (const state of ["succeeded", "running"] as const) {
			const { unmount, container } = renderBody(
				readyState({ populationStatus: { state, availability: "partial" } }),
			);
			expect(container.textContent).not.toContain("Couldn't load details");
			unmount();
		}
	});

	it("explains that only this schema opens here when the entity is another schema", () => {
		const state = fixtureSchema.mapSummary(
			readyQueryResult(
				decodeMediaSummaryResult(fixtureSummaryRecipe, {
					summary: [],
					requested: [{ schemaSlug: "show" }],
				}),
			),
		);
		const { unmount, container } = renderBody(state);

		expect(container.textContent).toContain("Unavailable");
		expect(container.textContent).toContain("This can't be opened here.");
		unmount();
	});

	it("separates an absent entity from a transport failure", () => {
		expect(
			fixtureSchema.mapSummary(
				readyQueryResult(
					decodeMediaSummaryResult(fixtureSummaryRecipe, { summary: [], requested: [] }),
				),
			),
		).toEqual({ reason: "missing", status: "unavailable" });
		expect(fixtureSchema.mapSummary(transportErrorQueryResult()).status).toBe("transport-error");
	});

	it("waits on a pending summary and retries a malformed one", () => {
		const loading = renderBody(fixtureSchema.mapSummary(pendingQueryResult()));
		expect(loading.container.textContent).toContain("Loading details…");
		loading.unmount();

		let refreshCount = 0;
		const failed = renderBody(fixtureSchema.mapSummary(malformedQueryResult()), {
			refresh: () => {
				refreshCount += 1;
			},
		});
		expect(failed.container.textContent).toContain("Couldn't load these details");
		const retry = Array.from(failed.container.querySelectorAll("button")).find(
			(button) => button.textContent === "Try again",
		);
		if (retry === undefined) {
			throw new Error("Expected the summary retry button");
		}
		fireEvent.click(retry);
		expect(refreshCount).toBe(1);
		failed.unmount();
	});

	it("titles the overview notice with the descriptor's credit copy while loading", () => {
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<fixtureSchema.ScreenBody
				compact
				safeAreaTop={0}
				settled={undefined}
				state={readyState()}
				refresh={() => undefined}
				panels={{ activity: null }}
				refreshOverview={() => undefined}
				overview={mapMediaOverview(pendingQueryResult())}
			/>,
		);

		expect(container.textContent).toContain("Credits");
		expect(container.textContent).toContain("Loading details…");
		unmount();
	});
});

describe("flat media overview", () => {
	it("keeps partial related data beside its progress notice", () => {
		const pending = renderBody(
			readyState({ relatedPopulationStatus: { state: "running", availability: "partial" } }),
		);
		expect(pending.container.textContent).toContain("Loading details…");
		expect(pending.container.textContent).toContain(flatPersonRow.name);
		expect(getByRole(pending.container, "button", { name: "View all companies" })).toBeDefined();
		expect(pending.container.textContent).toContain(`Part of ${flatGroupRow.name}`);
		pending.unmount();

		const emptyOverview = overviewOf({
			groups: [],
			people: [],
			companies: [],
			recommendations: [],
		});
		const pendingEmpty = renderBody(
			readyState({ relatedPopulationStatus: { state: "queued", availability: "missing" } }),
			{ overview: emptyOverview },
		);
		expect(pendingEmpty.container.textContent).toContain("Loading details…");
		pendingEmpty.unmount();

		const failedBase = renderBody(
			readyState({
				populationStatus: { state: "failed", availability: "missing" },
				relatedPopulationStatus: { state: "queued", availability: "missing" },
			}),
		);
		expect(failedBase.container.textContent).toContain("Loading details…");
		expect(failedBase.container.textContent).toContain(flatPersonRow.name);
		failedBase.unmount();
	});

	it.live(
		"says when the kernel refuses to retry a failed related level",
		() =>
			Effect.gen(function* () {
				const { unmount, container } = renderBody(
					readyState({ relatedPopulationStatus: { state: "failed", availability: "partial" } }),
					{
						adapter: {
							...noopAdapter,
							requestEnrichment: () =>
								Effect.fail(new RyotClientError({ reason: "invalid-request" })),
						},
					},
				);

				clickRyotElement(getByRole(container, "button", { name: "Try again" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(getByRole(container, "alert").textContent).toBe("Couldn't refresh. Try again."),
					),
				);
				unmount();
			}),
		testTimeout,
	);

	it.live(
		"reports a failed related level and retries it through the kernel",
		() =>
			Effect.gen(function* () {
				const retries: unknown[] = [];
				const { unmount, container } = renderBody(
					readyState({ relatedPopulationStatus: { state: "failed", availability: "partial" } }),
					{
						adapter: {
							...noopAdapter,
							requestEnrichment: (request) =>
								Effect.sync(() => {
									retries.push(request);
									return { enrichmentRequestId: "enrichment-job" };
								}),
						},
					},
				);

				expect(container.textContent).toContain("Couldn't load");
				expect(container.textContent).toContain(flatPersonRow.name);
				expect(container.textContent).not.toContain("Couldn't load details from");
				clickRyotElement(getByRole(container, "button", { name: "Try again" }));

				yield* Effect.promise(() =>
					waitFor(() =>
						expect(retries).toEqual([
							{
								action: "retry",
								entityId: "media-1",
								pluginId: "media-owner",
								operation: "population",
							},
						]),
					),
				);
				unmount();
			}),
		testTimeout,
	);

	it("renders the credits, recommendations and the group the item belongs to", () => {
		const { unmount, container } = renderBody(readyState());

		expect(container.textContent).toContain("People");
		expect(container.textContent).toContain("Companies");
		expect(container.textContent).toContain(flatPersonRow.name);
		expect(container.textContent).toContain(flatCompanyRow.name);
		expect(container.textContent).toContain(flatRecommendationRow.name);
		expect(container.textContent).toContain(`Part of ${flatGroupRow.name}`);
		expect(container.textContent).toContain("View movie series");
		expect(container.querySelector(`a[href="/e/${flatGroupRow.id}"]`)).not.toBeNull();
		expect(container.querySelector(`a[href="/e/${flatGroupMemberRow.id}"]`)).not.toBeNull();
		unmount();
	});

	it("shows every group the item belongs to", () => {
		const secondGroup = { ...flatGroupRow, id: "group-2", name: "Palahniuk Novels" };
		const { unmount, container } = renderBody(readyState(), {
			overview: overviewOf({ groups: [flatGroupRow, secondGroup] }),
		});

		expect(
			getAllByRole(container, "heading", { name: /^Part of / }).map(
				(heading) => heading.textContent,
			),
		).toEqual([`Part of ${flatGroupRow.name}`, `Part of ${secondGroup.name}`]);
		expect(container.querySelector(`a[href="/e/${secondGroup.id}"]`)).not.toBeNull();
		unmount();
	});

	it("keeps the group section for an item with no credits or recommendations", () => {
		const overview = overviewOf({ people: [], companies: [], recommendations: [] });

		expect(fixtureSchema.overviewIsEmpty(overview)).toBe(false);
		const { unmount, container } = renderBody(readyState(), { overview });

		expect(container.textContent).toContain(`Part of ${flatGroupRow.name}`);
		expect(container.textContent).not.toContain("People");
		unmount();
	});

	it("hides the group section when the group has no other members or is absent", () => {
		const noMembers = renderBody(readyState(), { overview: overviewOf({ members: [] }) });
		expect(noMembers.container.textContent).not.toContain("Part of");
		noMembers.unmount();

		const noGroup = renderBody(readyState(), { overview: overviewOf({ groups: [] }) });
		expect(noGroup.container.textContent).not.toContain("Part of");
		noGroup.unmount();
	});

	it("lists unlinked people in the people rail and unlinked publishers with the companies", () => {
		const overview = overviewOf({ unlinkedCreators: UNLINKED_CREATORS });
		const { unmount, container } = renderBody(readyState(), { overview });

		expect(container.textContent).toContain(flatPersonRow.name);
		expect(container.querySelector('[aria-label="Open Ann Author"]')).toBeNull();
		expect(container.querySelector('[aria-label="Open Pan Press"]')).toBeNull();
		const sections = Array.from(container.querySelectorAll("section"));
		expect(
			sections.find((section) => section.textContent.startsWith("People"))?.textContent,
		).toContain("Ann Author");
		expect(
			sections.find((section) => section.textContent.startsWith("Companies"))?.textContent,
		).toContain("Pan Press");
		unmount();
	});

	it("keeps an overview holding only unlinked creators", () => {
		const bare = { groups: [], people: [], companies: [], recommendations: [] };
		const onlyUnlinked = overviewOf({ ...bare, unlinkedCreators: UNLINKED_CREATORS });

		expect(fixtureSchema.overviewIsEmpty(onlyUnlinked)).toBe(false);
		expect(fixtureSchema.overviewIsEmpty(overviewOf(bare))).toBe(true);
		const { unmount, container } = renderBody(readyState(), { overview: onlyUnlinked });
		expect(container.textContent).toContain("Ann Author");
		unmount();
	});

	it("reports an overview with neither relations nor group members as empty", () => {
		expect(
			fixtureSchema.overviewIsEmpty(
				overviewOf({ people: [], members: [], companies: [], recommendations: [] }),
			),
		).toBe(true);
		expect(fixtureSchema.overviewIsEmpty(overviewOf())).toBe(false);
	});

	it("never builds a part-of section for a descriptor that declares no group", () => {
		const overview = Result.getOrThrow(
			bindRecipe(
				flatUngroupedFixtureRecipes.overviewRecipe({ reference: FLAT_OVERVIEW_INPUT.reference }),
				{ entityId: FLAT_OVERVIEW_INPUT.entityId },
			).decode({ data: flatOverviewData() }),
		);

		expect(ungroupedFixtureSchema.overviewIsEmpty(overview)).toBe(false);
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<ungroupedFixtureSchema.ScreenBody
				compact
				safeAreaTop={0}
				settled={undefined}
				refresh={() => undefined}
				panels={{ activity: null }}
				state={ungroupedReadyState()}
				refreshOverview={() => undefined}
				overview={mapMediaOverview(readyQueryResult(overview))}
			/>,
		);

		expect(container.textContent).toContain("People");
		expect(container.textContent).not.toContain("Part of");
		unmount();
	});

	it("resolves the group members' covers alongside the credit and recommendation art", () => {
		const overview = overviewOf({
			companies: [],
			recommendations: [],
			people: [{ ...flatPersonRow, image: { type: "s3", key: "person", purpose: "profile" } }],
		});

		expect(fixtureSchema.overviewManagedAssets(overview)).toEqual([
			{ type: "s3", key: "fc2-cover" },
			{ type: "s3", key: "person" },
		]);
	});

	it.live(
		"resolves the group tiles through the overview's managed asset provider",
		() =>
			Effect.gen(function* () {
				const overview = overviewOf();
				const { unmount, container } = mountRyotClient(
					resolvingAdapter,
					<ManagedAssetProvider assets={fixtureSchema.overviewManagedAssets(overview)}>
						<fixtureSchema.ScreenBody
							compact
							safeAreaTop={0}
							settled={undefined}
							state={readyState()}
							refresh={() => undefined}
							panels={{ activity: null }}
							refreshOverview={() => undefined}
							overview={mapMediaOverview(readyQueryResult(overview))}
						/>
					</ManagedAssetProvider>,
				);

				const tile = () =>
					container.querySelector(`a[href="/e/${flatGroupMemberRow.id}"] img`)?.getAttribute("src");

				yield* Effect.promise(() =>
					waitFor(() => expect(tile()).toBe("https://cdn.test/s3-fc2-cover")),
				);
				unmount();
			}),
		testTimeout,
	);
});

const railed = (overview: ReturnType<typeof overviewOf>) =>
	mountRyotClient(
		noopAdapter,
		<railedFixtureSchema.ScreenBody
			compact
			safeAreaTop={0}
			settled={undefined}
			state={readyState()}
			refresh={() => undefined}
			panels={{ activity: null }}
			refreshOverview={() => undefined}
			overview={mapMediaOverview(readyQueryResult(overview))}
		/>,
	);

describe("flat media descriptor rails", () => {
	it("renders each non-empty rail after the group section in descriptor order", () => {
		const { unmount, container } = railed(overviewOf());
		const text = container.textContent;

		expect(text).toContain("Movies");
		expect(text).toContain("Books");
		expect(text).not.toContain("Shows");
		expect(text.indexOf(`Part of ${flatGroupRow.name}`)).toBeLessThan(text.indexOf("Movies"));
		expect(text.indexOf("Movies")).toBeLessThan(text.indexOf("Books"));
		expect(container.querySelector('a[href="/e/rail-2"]')).not.toBeNull();
		unmount();
	});

	it("keeps an overview whose only content is a rail", () => {
		const bare = overviewOf({ groups: [], people: [], companies: [], recommendations: [] });

		expect(railedFixtureSchema.overviewIsEmpty(bare)).toBe(false);
		expect(fixtureSchema.overviewIsEmpty(bare)).toBe(true);
		const { unmount, container } = railed(bare);
		expect(container.textContent).toContain("Movies");
		unmount();
	});

	it("resolves rail covers through the overview's managed assets", () => {
		expect(railedFixtureSchema.overviewManagedAssets(overviewOf())).toEqual([
			{ type: "s3", key: "fc2-cover" },
			{ type: "s3", key: "rail-1-cover" },
			{ type: "s3", key: "rail-2-cover" },
		]);
	});
});

const art = (container: HTMLElement) => ({
	header: container.querySelector('img[src="https://images.test/fc-cover.jpg"]')?.className,
	recommendation: container.querySelector(`a[href="/e/${flatRecommendationRow.id}"] img`)
		?.className,
});

describe("flat media artwork aspect", () => {
	it("draws the header art and recommendation tiles in the descriptor's aspect", () => {
		const poster = renderBody(readyState());
		expect(art(poster.container).header).toContain("aspect-2/3");
		expect(art(poster.container).recommendation).toContain("aspect-2/3");
		poster.unmount();

		const square = mountRyotClient(
			noopAdapter,
			<ungroupedFixtureSchema.ScreenBody
				compact
				safeAreaTop={0}
				settled={undefined}
				refresh={() => undefined}
				panels={{ activity: null }}
				state={ungroupedReadyState()}
				refreshOverview={() => undefined}
				overview={mapMediaOverview(
					readyQueryResult(
						Result.getOrThrow(
							bindRecipe(
								flatUngroupedFixtureRecipes.overviewRecipe({
									reference: FLAT_OVERVIEW_INPUT.reference,
								}),
								{ entityId: FLAT_OVERVIEW_INPUT.entityId },
							).decode({ data: flatOverviewData() }),
						),
					),
				)}
			/>,
		);
		expect(art(square.container).header).toContain("aspect-square");
		expect(art(square.container).recommendation).toContain("aspect-square");
		square.unmount();
	});
});

describe("flat media activity tab", () => {
	it("summarises completions, the measure and the span", () => {
		const { unmount, container } = renderActivity(
			fixtureSchema.mapActivity(readyQueryResult(decodeFlatActivity())),
		);

		expect(container.textContent).toContain("Passes");
		expect(container.textContent).toContain("Time");
		expect(container.textContent).toContain("2h 49m");
		expect(container.textContent).toContain("Span");
		unmount();
	});

	it("renders one segment per completion with the descriptor's segment noun", () => {
		const { unmount, container } = renderActivity(
			fixtureSchema.mapActivity(readyQueryResult(repeatedFlatActivity())),
		);

		expect(container.textContent).toContain("Watch 2");
		expect(container.textContent).toContain("Watch 1");
		expect(container.textContent).toContain("Finished the item");
		unmount();
	});

	it("invites a first log when nothing was ever recorded", () => {
		const { unmount, container } = renderActivity(
			fixtureSchema.mapActivity(readyQueryResult(emptyFlatActivity())),
		);

		expect(container.textContent).toContain("No activity yet");
		expect(container.textContent).toContain("Nothing has been recorded for this item.");
		unmount();
	});

	it("reports transport and malformed activity failures as one load error", () => {
		const transport = renderActivity(fixtureSchema.mapActivity(transportErrorQueryResult()));
		expect(transport.container.textContent).toContain("Couldn't load activity");
		transport.unmount();

		const malformed = renderActivity(fixtureSchema.mapActivity(malformedQueryResult()));
		expect(malformed.container.textContent).toContain("Couldn't load activity");
		malformed.unmount();
	});
});

describe("flat media entity presentations", () => {
	test.each([false, true])(
		"uses membership, not lifecycle state, to mark titles (%s)",
		(member) => {
			const data = presentationData({ state: "complete" });
			const { unmount, container } = mountRyotClient(
				noopAdapter,
				<fixtureSchema.RowContent
					compact
					data={data}
					entityId="media-1"
					isInMediaLibrary={member}
				/>,
			);
			expect(container.querySelectorAll('[aria-label="In your library"]')).toHaveLength(
				member ? 1 : 0,
			);
			expect(container.textContent).toContain("Complete");
			unmount();
		},
	);

	it("keeps library-only saved-view cards and rows free of membership indicators", () => {
		const data = presentationData({ state: "complete" });
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<>
				<fixtureSchema.RowContent compact data={data} entityId="media-1" />
				<fixtureSchema.CardContent compact data={data} entityId="media-1" />
			</>,
		);
		expect(container.querySelector('[aria-label="In your library"]')).toBeNull();
		unmount();
	});

	it("shows the year and lifecycle state on the row", () => {
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<fixtureSchema.RowContent compact entityId="media-1" data={presentationData()} />,
		);

		expect(container.textContent).toContain("1999");
		expect(container.textContent).toContain("In progress");
		unmount();
	});

	it("hints at recorded progress only while the item is in progress", () => {
		const inProgress = mountRyotClient(
			noopAdapter,
			<fixtureSchema.CardContent compact entityId="media-1" data={presentationData()} />,
		);
		expect(inProgress.container.textContent).toContain("42% done");
		inProgress.unmount();

		const complete = mountRyotClient(
			noopAdapter,
			<fixtureSchema.CardContent
				compact
				entityId="media-1"
				data={presentationData({ state: "complete" })}
			/>,
		);
		expect(complete.container.textContent).not.toContain("42% done");
		expect(complete.container.textContent).toContain("Complete");
		complete.unmount();
	});
});

const rows = (items: readonly unknown[]) =>
	rowsResult(items, { limit: 100, hasMore: false, nextCursor: null });

const declaresInterest = declaresEntityWatch("media-1");

describe("flat media query entity interest", () => {
	declaresInterest(
		"summary",
		fixtureSchema.summaryQuery,
		{ data: { summary: rows([flatSummaryRow]), requested: rows([{ schemaSlug: "fixture" }]) } },
		["collection-1"],
	);
	declaresInterest("overview", fixtureSchema.overviewQuery, { data: flatOverviewData() }, [
		"person-1",
		"company-1",
		"media-2",
		"media-3",
	]);
	declaresInterest(
		"activity",
		fixtureSchema.activityQuery,
		{
			data: {
				events: rows([flatProgressEventRow]),
				collectionEvents: rows([flatCollectionAddedEventRow]),
				totals: rows([
					{
						completionCount: 1,
						consumedAmount: 169,
						unknownAmountCount: 0,
						consumptionProcessing: "ready",
					},
				]),
			},
		},
		["collection-1"],
	);
});

describe("flat media descriptor rail entity interest", () => {
	declaresInterest("overview", railedFixtureSchema.overviewQuery, { data: flatOverviewData() }, [
		"person-1",
		"company-1",
		"media-2",
		"media-3",
		"rail-1",
		"rail-2",
	]);
});
