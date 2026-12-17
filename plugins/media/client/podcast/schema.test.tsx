import { afterEach, describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { podcastRecipes } from "../../shared/podcast-recipes";
import {
	decodePodcastActivity,
	decodePodcastOverview,
	decodePodcastSummary,
} from "../../tests/client/podcast/fixtures";
import { readyQueryResult } from "../../tests/client/query-result-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { testMediaCopy } from "../../tests/client/test-text";
import { mapMediaOverview } from "../media/overview-state";
import { podcastEpisodeCountLine } from "./episodes";
import {
	podcastActivityCoverage,
	podcastPresentationDetail,
	podcastPresentationFacts,
	podcastSchema,
	podcastSummaryFacts,
} from "./schema";

const noopAdapter = {
	query: () => Effect.succeed({}),
	watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
};

const presentationRow = {
	id: "podcast-1",
	name: "Reply All",
	publishDate: null,
	publishYear: 2014,
	restriction: null,
	airedEpisodes: 400,
	upcomingEpisodes: 0,
	watchedEpisodes: 183,
	state: "in_progress",
	schemaSlug: "podcast",
	inProgressEpisodes: 1,
	explicitLanguage: null,
	productionStatus: "Ended",
	translationStatus: { state: "idle", availability: "none" },
	populationStatus: { state: "succeeded", availability: "complete" },
	image: { type: "remote", url: "https://images.test/reply-all.jpg" },
	relatedPopulationStatus: { state: "succeeded", availability: "complete" },
};

const presentationData = (overrides: Record<string, unknown> = {}) => {
	const decoded = podcastRecipes.presentationSource.decode({ ...presentationRow, ...overrides });
	if (decoded._tag === "Failure") {
		throw new Error("Expected decoded presentation data");
	}
	return { ...decoded.success, batchAssets: [] };
};

const renderOverview = () =>
	mountRyotClient(
		noopAdapter,
		<podcastSchema.ScreenBody
			compact
			safeAreaTop={0}
			settled={undefined}
			refresh={() => undefined}
			refreshOverview={() => undefined}
			panels={{ episodes: null, activity: null }}
			state={{ status: "ready", summary: decodePodcastSummary() }}
			overview={mapMediaOverview(readyQueryResult(decodePodcastOverview()))}
		/>,
	);

afterEach(() => {
	document.body.innerHTML = "";
});

describe("podcast schema", () => {
	it("lists the published episode count", () => {
		expect(podcastSummaryFacts(decodePodcastSummary(), testMediaCopy)).toEqual([
			{ inline: true, icon: "podcast", label: "Episodes", value: "412 episodes" },
		]);
		expect(
			podcastSummaryFacts(decodePodcastSummary({ totalEpisodes: null }), testMediaCopy),
		).toEqual([]);
	});

	it("heads the summary with progress over aired episodes and the upcoming count", () => {
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<podcastSchema.ScreenBody
				compact
				safeAreaTop={0}
				settled={undefined}
				refresh={() => undefined}
				refreshOverview={() => undefined}
				panels={{ episodes: null, activity: null }}
				overview={mapMediaOverview(readyQueryResult(decodePodcastOverview()))}
				state={{ status: "ready", summary: decodePodcastSummary({ upcomingEpisodes: 3 }) }}
			/>,
		);

		expect(container.textContent).toContain("183 of 400 complete, 3 upcoming");
		unmount();
	});

	it("titles the credits as hosts and networks and offers no where to watch", () => {
		const { unmount, container } = renderOverview();

		expect(container.textContent).toContain("Hosts & guests");
		expect(container.textContent).toContain("Networks & publishers");
		expect(container.textContent).not.toContain("Where to watch");
		unmount();
	});

	it("routes the providers' unlinked creators into the people and company rails", () => {
		const { unmount, container } = renderOverview();

		expect(container.textContent).toContain("PJ Vogt");
		expect(container.textContent).toContain("Gimlet Media");
		unmount();
	});

	it("draws square art and hints how much of the feed has been played", () => {
		const data = presentationData();
		const card = mountRyotClient(
			noopAdapter,
			<podcastSchema.CardContent compact data={data} entityId="podcast-1" />,
		);
		expect(card.container.querySelector("article > a > * > *")?.className).toContain(
			"aspect-square",
		);
		card.unmount();

		const row = mountRyotClient(
			noopAdapter,
			<podcastSchema.RowContent compact data={data} entityId="podcast-1" />,
		);
		expect(row.container.querySelector("article > a > *")?.className).toContain("h-14 w-14");
		row.unmount();

		expect(podcastPresentationFacts(data, testMediaCopy)).toEqual(["Ended"]);
		expect(
			podcastPresentationFacts(presentationData({ explicitLanguage: true }), testMediaCopy),
		).toEqual(["Ended", "Explicit"]);
		expect<string | undefined>(podcastPresentationDetail(data, testMediaCopy)).toBe(
			"400 aired episodes · 183 played · 1 episode in progress",
		);
		expect(
			podcastPresentationDetail(presentationData({ airedEpisodes: 0 }), testMediaCopy),
		).toBeUndefined();
	});

	it("counts the feed from the summary aggregates", () => {
		expect<string | undefined>(podcastEpisodeCountLine(testMediaCopy, decodePodcastSummary())).toBe(
			"412 episodes · 183 played",
		);
		expect<string | undefined>(
			podcastEpisodeCountLine(testMediaCopy, decodePodcastSummary({ watchedEpisodes: 0 })),
		).toBe("412 episodes");
		expect(
			podcastEpisodeCountLine(
				testMediaCopy,
				decodePodcastSummary({ airedEpisodes: 0, totalEpisodes: null }),
			),
		).toBeUndefined();
		expect(podcastEpisodeCountLine(testMediaCopy, undefined)).toBeUndefined();
	});

	it("shows one Episodes coverage bar for the whole feed", () => {
		expect(podcastActivityCoverage(decodePodcastActivity())).toEqual({
			headline: { total: 400, watched: 183 },
			rows: [
				{
					total: 400,
					percent: 46,
					watched: 183,
					key: "podcast-1",
					label: catalogMessage("property.episodes"),
				},
			],
		});
		expect(podcastActivityCoverage(decodePodcastActivity({ coverage: [] })).rows).toEqual([]);
	});

	it("records listens rather than watches", () => {
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<podcastSchema.Activity
				compact
				entityId="media-1"
				refresh={() => undefined}
				state={podcastSchema.mapActivity(readyQueryResult(decodePodcastActivity()))}
			/>,
		);

		expect(container.querySelector('[aria-label="Listen record"]')).not.toBeNull();
		expect(container.textContent).toContain("Completed listens");
		expect(container.textContent).toContain("Finished the podcast");
		unmount();
	});
});
