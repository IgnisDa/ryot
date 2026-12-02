import { afterEach, describe, expect, it } from "bun:test";

import { Effect, Result } from "@ryot-app/plugin-client-sdk/effect";
import { bindRecipe } from "@ryot-app/ryotql-recipes/test-utils";

import { videoGameRecipes } from "../../shared/video-game-recipes";
import {
	FLAT_OVERVIEW_INPUT,
	flatOverviewData,
	flatOverviewRows,
	flatRecommendationRow,
} from "../../tests/client/flat-media/overview-fixture";
import { decodeFlatPresentation } from "../../tests/client/flat-media/presentation-fixture";
import {
	decodeFlatSummary,
	FLAT_SUMMARY_INPUT,
} from "../../tests/client/flat-media/summary-fixture";
import { rowsResult } from "../../tests/client/query-result-fixture";
import { renderMediaScreenBody } from "../../tests/client/screen-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { testMediaCopy } from "../../tests/client/test-text";
import {
	videoGameOverviewRails,
	videoGamePresentationFacts,
	videoGameSchema,
	videoGameSummaryFacts,
} from "./schema";

const noopAdapter = { query: () => Effect.succeed({}) };

const relatedRow = (id: string, name: string, kind: null | string) => ({
	...flatRecommendationRow,
	id,
	name,
	kind,
});

const videoGameOverview = (
	related: {
		readonly moreDerivatives?: boolean;
		readonly originals?: readonly Record<string, unknown>[];
		readonly derivatives?: readonly Record<string, unknown>[];
	} = {},
) =>
	Result.getOrThrow(
		bindRecipe(videoGameRecipes.overviewRecipe({ reference: FLAT_OVERVIEW_INPUT.reference }), {
			entityId: FLAT_OVERVIEW_INPUT.entityId,
		}).decode({
			data: {
				...flatOverviewData(),
				originals: flatOverviewRows(related.originals ?? []),
				derivatives: rowsResult(related.derivatives ?? [], {
					limit: 60,
					hasMore: related.moreDerivatives === true,
					nextCursor: related.moreDerivatives === true ? "derivatives-cursor" : null,
				}),
			},
		}),
	);

const videoGameFields = {
	gameType: "Port",
	timeToBeat: { mainStory: 600, mainAndExtras: 900, completionist: 1500 },
	platformReleases: [
		{ name: "PlayStation 5", releaseDate: "2022-02-25", releaseRegion: "Worldwide" },
		{ name: "PC" },
	],
};

const videoGameSummary = (overrides: Record<string, unknown> = {}) =>
	decodeFlatSummary(
		bindRecipe(videoGameRecipes.summaryRecipe({ reference: FLAT_SUMMARY_INPUT.reference }), {
			entityId: FLAT_SUMMARY_INPUT.entityId,
		}),
		{ ...videoGameFields, ...overrides },
	);
const renderBody = (
	overrides: Record<string, unknown> = {},
	overview: ReturnType<typeof videoGameOverview> = videoGameOverview(),
) => renderMediaScreenBody(videoGameSchema, videoGameSummary(overrides), overview);

const presentationData = (timeToBeatMainAndExtras: null | number) =>
	decodeFlatPresentation(videoGameRecipes, { timeToBeatMainAndExtras, schemaSlug: "video-game" });

afterEach(() => {
	document.body.innerHTML = "";
});

describe("video game schema", () => {
	it("lists the game type and time to beat, dropping each when unrecorded", () => {
		expect(videoGameSummaryFacts(videoGameSummary(), testMediaCopy)).toEqual([
			{ value: "Port", label: "Type", icon: "gamepad-2" },
			{ value: "15h", icon: "hourglass", label: "Time to beat" },
		]);
		expect(videoGameSummaryFacts(videoGameSummary({ timeToBeat: null }), testMediaCopy)).toEqual([
			{ value: "Port", label: "Type", icon: "gamepad-2" },
		]);
		expect(
			videoGameSummaryFacts(
				videoGameSummary({ gameType: null, timeToBeat: { mainStory: 600 } }),
				testMediaCopy,
			),
		).toEqual([]);
	});

	it("titles one rail per original, then groups derivatives by kind in priority order", () => {
		const rails = videoGameOverviewRails(
			videoGameOverview({
				originals: [
					relatedRow("g-0", "Skyrim", "Port"),
					relatedRow("g-8", "Oblivion", null),
					relatedRow("g-9", "Morrowind", "Fan Remake"),
				],
				derivatives: [
					relatedRow("g-1", "Beyond Skyrim", "Mod"),
					relatedRow("g-2", "Dawnguard", "DLC"),
					relatedRow("g-3", "Skyrim PS3", "Port"),
					relatedRow("g-4", "Skyrim Anniversary", "Remaster"),
					relatedRow("g-5", "Zed", "Zeta"),
					relatedRow("g-6", "Loose", null),
					relatedRow("g-7", "Skyrim Switch", "Port"),
				],
			}),
		);

		expect<(string | string[])[][]>(
			rails.map((rail) => [
				typeof rail.title === "string" ? rail.title : testMediaCopy.local(rail.title),
				rail.items.map((item) => item.id),
			]),
		).toEqual([
			["Port of Skyrim", ["g-0"]],
			["Related to Oblivion", ["g-8"]],
			["Fan Remake of Morrowind", ["g-9"]],
			["Ports", ["g-3", "g-7"]],
			["Remasters", ["g-4"]],
			["DLC", ["g-2"]],
			["Mods", ["g-1"]],
			["Related", ["g-6"]],
			["Zeta", ["g-5"]],
		]);
	});

	it("renders the related rails on the overview and drops them when there are none", () => {
		const related = renderBody(
			{},
			videoGameOverview({
				derivatives: [relatedRow("g-3", "Skyrim PS3", "Remake")],
				originals: [
					relatedRow("g-0", "Skyrim", "Port"),
					relatedRow("g-8", "Oblivion", null),
					relatedRow("g-9", "Morrowind", "Fan Remake"),
				],
			}),
		);
		expect(related.container.textContent).toContain("Port of Skyrim");
		expect(related.container.textContent).toContain("Remakes");
		expect(related.container.querySelector('a[href="/e/g-3"]')).not.toBeNull();
		related.unmount();

		const bare = renderBody();
		expect(bare.container.textContent).not.toContain("Remakes");
		expect(bare.container.textContent).not.toContain("Port of Skyrim");
		bare.unmount();
	});

	it("offers the whole list of derived games only when the overview holds their first page", () => {
		const derivatives = [relatedRow("g-1", "Dawnguard", "DLC"), relatedRow("g-2", "Mod", "Mod")];
		const actions = (moreDerivatives: boolean) =>
			videoGameOverviewRails(videoGameOverview({ derivatives, moreDerivatives })).map(
				(rail) => rail.action !== undefined,
			);
		expect(actions(true)).toEqual([true, false]);
		expect(actions(false)).toEqual([false, false]);
		const body = renderBody({}, videoGameOverview({ derivatives, moreDerivatives: true }));
		expect(
			[...body.container.querySelectorAll("button")].map((button) => button.textContent),
		).toContain("View all");
		body.unmount();
	});

	it("titles the credits for games and names the group a collection", () => {
		const { unmount, container } = renderBody();

		expect(container.textContent).toContain("Cast & credits");
		expect(container.textContent).toContain("Developers & publishers");
		expect(container.textContent).toContain("View collection");
		unmount();
	});

	it("renders every pace and platform release the providers recorded", () => {
		const { unmount, container } = renderBody();

		expect(container.textContent).toContain("How long to beat");
		expect(container.textContent).toContain("Main + extras");
		expect(container.textContent).toContain("10h");
		expect(container.textContent).toContain("25h");
		expect(container.textContent).toContain("Platforms");
		expect(container.textContent).toContain("PlayStation 5");
		expect(container.textContent).toContain(" · Worldwide");
		expect(container.textContent).toContain("2022");
		expect(container.textContent).toContain("PC");
		unmount();
	});

	it("drops both game sections when neither property was populated", () => {
		const { unmount, container } = renderBody({ timeToBeat: null, platformReleases: null });

		expect(container.textContent).not.toContain("How long to beat");
		expect(container.textContent).not.toContain("Platforms");
		unmount();
	});

	it("reads the time to beat on rows and hints how much was played", () => {
		const data = presentationData(videoGameFields.timeToBeat.mainAndExtras);

		expect(videoGamePresentationFacts(data, testMediaCopy)).toEqual(["15h"]);
		expect(videoGamePresentationFacts(presentationData(null), testMediaCopy)).toEqual([]);
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<videoGameSchema.CardContent compact data={data} entityId="media-1" />,
		);
		expect(container.textContent).toContain("15h");
		expect(container.textContent).toContain("42% played");
		unmount();
	});
});
