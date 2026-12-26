import { afterEach, describe, expect } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { fireEvent, getByRole } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";
import type { ReactNode } from "react";

import { catalogMessage } from "../../shared/messages.generated";
import {
	decodeShowOverview,
	showCompanyRow,
	showPersonRow,
	showRecommendationRow,
} from "../../tests/client/show/overview-fixture";
import { decodeShowSummary } from "../../tests/client/show/summary-fixture";
import { artworkSummaryFixture } from "../../tests/client/summary-fixture";
import { flushRyotClient, mountRyotClient } from "../../tests/client/test-support";
import {
	MediaOverview,
	MediaOverviewRelations,
	type MediaOverviewRelationsRender,
	mediaWatchProvidersTrailing,
} from "./overview";
import { type MediaOverviewState, mediaRelationsAreEmpty } from "./overview-state";
import { mediaTrailersLeading } from "./trailers";

const noopAdapter = { query: () => Effect.succeed({}) };

const relationsRender: MediaOverviewRelationsRender<Overview> = ({ overview }) => (
	<MediaOverviewRelations
		compact
		aspect="portrait"
		overview={overview}
		peopleAction={null}
		copy={{
			people: catalogMessage("credits.cast-crew"),
			notice: catalogMessage("credits.notice.movie"),
			companies: catalogMessage("credits.production-companies"),
		}}
	/>
);

type Overview = ReturnType<typeof decodeShowOverview>;

const readyOverview = decodeShowOverview();

const watchProvidersTrailing = mediaWatchProvidersTrailing<ReturnType<typeof decodeShowSummary>>(
	(summary) => summary,
);

const overviewScreen = (input: {
	readonly refreshOverview?: () => void;
	readonly overview: MediaOverviewState<Overview>;
	readonly media?: ReturnType<typeof decodeShowSummary>;
	readonly trailing?: (slot: { readonly compact: boolean }) => ReactNode;
}) => {
	const media = input.media ?? decodeShowSummary();
	return (
		<MediaOverview
			compact
			media={media}
			safeAreaTop={0}
			aspect="portrait"
			overview={input.overview}
			relations={relationsRender}
			isEmpty={mediaRelationsAreEmpty}
			noticeTitle={catalogMessage("credits.cast-crew")}
			refreshOverview={input.refreshOverview ?? (() => undefined)}
			trailing={input.trailing ?? ((slot) => watchProvidersTrailing({ ...slot, summary: media }))}
		/>
	);
};

afterEach(() => {
	document.body.innerHTML = "";
});

const imagesShown = (
	images: Parameters<typeof artworkSummaryFixture>[0],
	summary: Parameters<typeof decodeShowSummary>[0] = {},
) => {
	const { unmount, container } = mountRyotClient(
		noopAdapter,
		overviewScreen({
			overview: { status: "ready", overview: readyOverview },
			media: decodeShowSummary({ ...artworkSummaryFixture(images), ...summary }),
		}),
	);
	const shown = container.textContent.includes("View all images");
	unmount();
	return shown;
};

const customEmptyShown = (isCustom: boolean, overview: Overview) => {
	const { unmount, container } = mountRyotClient(
		noopAdapter,
		overviewScreen({
			overview: { overview, status: "ready" },
			media: decodeShowSummary({ isCustom, ...artworkSummaryFixture([]) }),
		}),
	);
	const said = container.textContent.includes("No other details yet");
	unmount();
	return said;
};

describe("MediaOverview", () => {
	it("offers the images only when there are more than the cover beside the title", () => {
		const cover = { type: "remote", purpose: "cover", url: "https://images.test/a.jpg" } as const;
		expect(imagesShown([cover])).toBe(false);
		expect(
			imagesShown([cover], { translationStatus: { state: "queued", availability: "missing" } }),
		).toBe(true);
		const localized = { ...cover, url: "https://images.test/localized.jpg" };
		expect(imagesShown([cover], { image: localized })).toBe(true);
		expect(imagesShown([cover, { ...cover, url: "https://images.test/b.jpg" }])).toBe(true);
	});

	it("says so when a title the person added has nothing to show", () => {
		const empty = decodeShowOverview({ people: [], companies: [], recommendations: [] });
		expect(customEmptyShown(true, empty)).toBe(true);
		expect(customEmptyShown(false, empty)).toBe(false);
		expect(customEmptyShown(true, readyOverview)).toBe(false);
	});

	it("lists trailers that open on YouTube and none when there are none", () => {
		const opened: string[] = [];
		const { unmount, rerender, container } = mountRyotClient(
			{ ...noopAdapter, openExternalLink: ({ url }) => Effect.sync(() => void opened.push(url)) },
			mediaTrailersLeading({
				compact: true,
				summary: { trailers: [{ youtubeId: "official-01", name: "Official Trailer" }] },
			}),
		);
		fireEvent.click(getByRole(container, "link", { name: "Watch Official Trailer on YouTube" }));
		expect(opened).toEqual(["https://www.youtube.com/watch?v=official-01"]);
		rerender(mediaTrailersLeading({ compact: true, summary: { trailers: [] } }));
		expect(container.textContent).not.toContain("Trailers");
		unmount();
	});

	it("marks saved people, companies and recommendations without marking other titles", () => {
		const overview = decodeShowOverview({
			people: [{ ...showPersonRow, isInMediaLibrary: true }],
			companies: [{ ...showCompanyRow, isInMediaLibrary: true }],
			recommendations: [
				{ ...showRecommendationRow, isInMediaLibrary: true },
				{ ...showRecommendationRow, id: "show-3", name: "Not saved", isInMediaLibrary: false },
			],
		});
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			overviewScreen({ overview: { overview, status: "ready" } }),
		);
		for (const id of [showPersonRow.id, showCompanyRow.id, showRecommendationRow.id]) {
			expect(
				container.querySelector(`a[href="/e/${id}"] [aria-label="In your library"]`),
			).not.toBeNull();
		}
		expect(
			container.querySelector('a[href="/e/show-3"] [aria-label="In your library"]'),
		).toBeNull();
		unmount();
	});

	it.effect(
		"filters the providers, link and attribution by the saved viewing country",
		() =>
			Effect.gen(function* () {
				const { unmount, container } = mountRyotClient(
					{ ...noopAdapter, readUserSettings: () => Effect.succeed({ viewingRegion: "GB" }) },
					overviewScreen({ overview: { status: "ready", overview: readyOverview } }),
				);

				yield* Effect.promise(() => flushRyotClient());

				expect(container.textContent).toContain("Where to watch");
				expect(container.textContent).toContain("Netflix");
				expect(container.textContent).not.toContain("Apple TV");
				expect(container.textContent).toContain("Availability in United Kingdom, from JustWatch.");
				expect(container.textContent).not.toContain("View all options");
				unmount();
			}),
		testTimeout,
	);

	it.effect(
		"uses the watch link for the saved country",
		() =>
			Effect.gen(function* () {
				const { unmount, container } = mountRyotClient(
					{ ...noopAdapter, readUserSettings: () => Effect.succeed({ viewingRegion: "US" }) },
					overviewScreen({ overview: { status: "ready", overview: readyOverview } }),
				);
				yield* Effect.promise(() => flushRyotClient());

				expect(container.textContent).toContain("Apple TV");
				expect(container.textContent).toContain("Availability in United States, from JustWatch.");
				expect(
					container.querySelector('a[href="https://www.themoviedb.org/tv/1/watch?locale=US"]'),
				).not.toBeNull();
				unmount();
			}),
		testTimeout,
	);

	it.effect(
		"hides unavailable countries rather than showing another country's providers",
		() =>
			Effect.gen(function* () {
				const { unmount, container } = mountRyotClient(
					{ ...noopAdapter, readUserSettings: () => Effect.succeed({ viewingRegion: "FR" }) },
					overviewScreen({ overview: { status: "ready", overview: readyOverview } }),
				);
				yield* Effect.promise(() => flushRyotClient());

				expect(container.textContent).not.toContain("Where to watch");
				expect(container.textContent).not.toContain("JustWatch");
				unmount();
			}),
		testTimeout,
	);
});
