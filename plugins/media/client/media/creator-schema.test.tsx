import { afterEach, describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	creatorActivityData,
	creatorCollectionAddedEventRow,
} from "../../tests/client/creator/activity-fixture";
import {
	creatorAlbumCreditRow,
	creatorMovieCreditRow,
	creatorOverviewData,
	decodeCreatorOverview,
} from "../../tests/client/creator/overview-fixture";
import { creatorFixtureSchema } from "../../tests/client/creator/schema-fixture";
import {
	creatorSummaryRow,
	decodeCreatorSummaryResult,
} from "../../tests/client/creator/summary-fixture";
import { declaresEntityWatch } from "../../tests/client/interest-fixture";
import { readyQueryResult } from "../../tests/client/query-result-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { mapMediaOverview } from "./overview-state";

const noopAdapter = { query: () => Effect.succeed({}) };

const FILLED_CREDITS = {
	movie: { items: [creatorMovieCreditRow] },
	"music-group": { items: [creatorAlbumCreditRow] },
};

const readyState = (summary: Record<string, unknown> = creatorSummaryRow) =>
	creatorFixtureSchema.mapSummary(readyQueryResult(decodeCreatorSummaryResult([summary])));

const renderBody = (
	overview = decodeCreatorOverview(FILLED_CREDITS),
	state: ReturnType<typeof readyState> = readyState(),
) =>
	mountRyotClient(
		noopAdapter,
		<creatorFixtureSchema.ScreenBody
			compact
			state={state}
			safeAreaTop={0}
			settled={undefined}
			refresh={() => undefined}
			panels={{ activity: null }}
			refreshOverview={() => undefined}
			overview={mapMediaOverview(readyQueryResult(overview))}
		/>,
	);

afterEach(() => {
	document.body.innerHTML = "";
});

describe("creator credit rails", () => {
	it("offers view all only on a section with more credits", () => {
		const { unmount, container } = renderBody(
			decodeCreatorOverview({
				...FILLED_CREDITS,
				movie: { hasMore: true, items: [creatorMovieCreditRow] },
			}),
		);
		const sections = Array.from(container.querySelectorAll("section"));

		expect(
			sections.find((section) => section.textContent.startsWith("Movies"))?.textContent,
		).toContain("View all");
		expect(
			sections.find((section) => section.textContent.startsWith("Albums"))?.textContent,
		).not.toContain("View all");
		unmount();
	});

	it("shows when a video came out and its length instead of the creator role", () => {
		const video = {
			...creatorMovieCreditRow,
			roles: [],
			id: "video-1",
			character: null,
			roleCodes: ["creator"],
		};
		const { unmount, container } = renderBody(
			decodeCreatorOverview({
				video: {
					items: [
						{ ...video, name: "Dated", duration: 3735, publishDate: "2026-03-12" },
						{ ...video, id: "video-2", duration: null, name: "Undated", publishDate: null },
					],
				},
			}),
		);
		const section = Array.from(container.querySelectorAll("section")).find((candidate) =>
			candidate.textContent.startsWith("Videos"),
		);

		expect(section?.textContent).toBe("VideosDDatedMar 12, 2026 · 1:02:15UUndated");
		unmount();
	});
});

const declaresInterest = declaresEntityWatch("creator-1");

describe("creator query entity interest", () => {
	declaresInterest(
		"overview",
		creatorFixtureSchema.overviewQuery,
		{ data: creatorOverviewData(FILLED_CREDITS) },
		[creatorMovieCreditRow.id, creatorAlbumCreditRow.id],
	);
	declaresInterest(
		"activity",
		creatorFixtureSchema.activityQuery,
		{ data: creatorActivityData() },
		[creatorCollectionAddedEventRow.collectionId],
	);
});
