import { afterEach, describe, expect, test } from "bun:test";

import { type RyotClientAdapter, RyotClientError } from "@ryot-io/plugin-client-sdk";
import { ManagedAssetProvider } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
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
	flatCollectionAddedEventRow,
	flatProgressEventRow,
} from "../../tests/client/flat-media/activity-fixture";
import {
	decodeFlatOverview,
	fixtureOverviewRecipe,
	flatGroupMemberRow,
	flatGroupRow,
	flatOverviewData,
	flatPersonRow,
} from "../../tests/client/flat-media/overview-fixture";
import { flatFixtureRecipes } from "../../tests/client/flat-media/recipes";
import { fixtureSchema, railedFixtureSchema } from "../../tests/client/flat-media/schema-fixture";
import {
	fixtureSummaryRecipe,
	flatSummaryRow,
} from "../../tests/client/flat-media/summary-fixture";
import { declaresEntityWatch } from "../../tests/client/interest-fixture";
import { readyQueryResult, rowsResult } from "../../tests/client/query-result-fixture";
import { decodeMediaSummaryResult } from "../../tests/client/summary-fixture";
import { clickRyotElement, mountRyotClient } from "../../tests/client/test-support";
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

const presentationData = (overrides: Record<string, unknown> = {}) => {
	const decoded = flatFixtureRecipes.presentationSource.decode({
		id: "media-1",
		position: null,
		publishDate: null,
		publishYear: 1999,
		restriction: null,
		name: "Fight Club",
		positionTotal: null,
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

	it("hints at recorded progress only while the item is in progress", () => {
		const inProgress = mountRyotClient(
			noopAdapter,
			<fixtureSchema.CardContent compact entityId="media-1" data={presentationData()} />,
		);
		expect(inProgress.container.textContent).toContain("42% through");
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
