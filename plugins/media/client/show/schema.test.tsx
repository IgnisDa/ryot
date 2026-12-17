import { afterEach, describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { showRecipes } from "../../shared/show-recipes";
import { readyQueryResult } from "../../tests/client/query-result-fixture";
import { decodeShowActivity } from "../../tests/client/show/activity-fixture";
import { decodeShowOverview } from "../../tests/client/show/overview-fixture";
import { decodeShowSummary } from "../../tests/client/show/summary-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { testMediaCopy } from "../../tests/client/test-text";
import { mapMediaOverview } from "../media/overview-state";
import { viewerRegion } from "../media/watch-providers";
import {
	showActivityCoverage,
	showPresentationDetail,
	showPresentationFacts,
	showSchema,
	showSummaryFacts,
} from "./schema";

const noopAdapter = {
	query: () => Effect.succeed({}),
	watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
};

const presentationRow = {
	id: "show-1",
	storedSeasons: 2,
	name: "Severance",
	publishDate: null,
	publishYear: 2022,
	airedEpisodes: 19,
	restriction: null,
	schemaSlug: "show",
	upcomingEpisodes: 0,
	watchedEpisodes: 11,
	state: "in_progress",
	inProgressEpisodes: 1,
	productionStatus: "Returning Series",
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	image: { type: "remote", url: "https://images.test/severance.jpg" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

const presentationData = (overrides: Record<string, unknown> = {}) => {
	const decoded = showRecipes.presentationSource.decode({ ...presentationRow, ...overrides });
	if (decoded._tag === "Failure") {
		throw new Error("Expected decoded presentation data");
	}
	return { ...decoded.success, batchAssets: [] };
};

afterEach(() => {
	document.body.innerHTML = "";
});

describe("show schema", () => {
	it("displays the source language name independently of show status", () => {
		expect(
			showSummaryFacts(
				decodeShowSummary({ totalSeasons: null, totalEpisodes: null, originalLanguage: "fr" }),
				testMediaCopy,
			),
		).toEqual([{ icon: "globe", value: "French", label: "Original language" }]);
	});

	it("lists the provider's season and episode counts", () => {
		expect(showSummaryFacts(decodeShowSummary(), testMediaCopy)).toEqual([
			{ inline: true, label: "Season", icon: "layers-3", value: "1 season" },
			{ icon: "tv", inline: true, label: "Episodes", value: "4 episodes" },
		]);
		expect(
			showSummaryFacts(
				decodeShowSummary({ totalSeasons: null, totalEpisodes: null }),
				testMediaCopy,
			),
		).toEqual([]);
	});

	it("titles the credits as cast and companies and offers where to watch", () => {
		const { unmount, container } = mountRyotClient(
			{ ...noopAdapter, readUserSettings: () => Effect.succeed({ viewingRegion: "auto" }) },
			<showSchema.ScreenBody
				compact
				safeAreaTop={0}
				settled={undefined}
				refresh={() => undefined}
				refreshOverview={() => undefined}
				panels={{ episodes: null, activity: null }}
				overview={mapMediaOverview(readyQueryResult(decodeShowOverview()))}
				state={{
					status: "ready",
					summary: decodeShowSummary({
						watchProviders: [
							{
								link: null,
								country: viewerRegion() ?? "US",
								providers: [{ image: null, name: "Netflix", offers: ["stream"] }],
							},
						],
					}),
				}}
			/>,
		);

		expect(container.textContent).toContain("Cast & crew");
		expect(container.textContent).toContain("Production companies");
		expect(container.textContent).toContain("Where to watch");
		unmount();
	});

	it("hints how far a stored show has been watched on cards and rows", () => {
		const data = presentationData();
		const card = mountRyotClient(
			noopAdapter,
			<showSchema.CardContent compact data={data} entityId="show-1" />,
		);

		expect(card.container.querySelector("article > a > *")?.className).toContain("aspect-2/3");
		expect(card.container.textContent).toContain("Returning Series");
		expect(card.container.textContent).toContain("In progress");
		card.unmount();

		expect(showPresentationFacts(data)).toEqual(["Returning Series"]);
		expect<string | undefined>(showPresentationDetail(data, testMediaCopy)).toBe(
			"2 stored seasons · 11 of 19 aired episodes watched · 1 episode in progress",
		);
		expect(
			showPresentationDetail(
				presentationData({
					storedSeasons: 0,
					airedEpisodes: 0,
					watchedEpisodes: 0,
					upcomingEpisodes: 0,
					inProgressEpisodes: 0,
				}),
				testMediaCopy,
			),
		).toBeUndefined();
	});

	it("maps every season to a coverage row and keeps specials out of the headline", () => {
		const coverage = showActivityCoverage(decodeShowActivity());

		expect(coverage.rows).toEqual([
			{
				total: 4,
				watched: 2,
				percent: 50,
				key: "season-1",
				label: catalogMessage("log.season", { season: 1 }),
			},
			{
				total: 2,
				watched: 0,
				percent: 0,
				key: "season-0",
				label: catalogMessage("log.season-specials"),
			},
		]);
		expect(coverage.headline).toEqual({ total: 4, watched: 2 });
	});

	it("records watches rather than listens", () => {
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<showSchema.Activity
				compact
				entityId="media-1"
				refresh={() => undefined}
				state={showSchema.mapActivity(readyQueryResult(decodeShowActivity()))}
			/>,
		);

		expect(container.querySelector('[aria-label="Watch record"]')).not.toBeNull();
		expect(container.textContent).toContain("Completed watches");
		expect(container.textContent).toContain("This watch");
		expect(container.textContent).toContain("Coverage");
		expect(container.textContent).toContain("Finished the show");
		unmount();
	});
});
