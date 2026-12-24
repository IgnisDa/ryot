import { afterEach, describe, expect, it } from "bun:test";

import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { videoGameRecipes } from "../../shared/video-game-recipes";
import {
	FLAT_OVERVIEW_INPUT,
	flatOverviewData,
	flatOverviewRows,
	flatRecommendationRow,
} from "../../tests/client/flat-media/overview-fixture";
import {
	decodeFlatSummary,
	FLAT_SUMMARY_INPUT,
} from "../../tests/client/flat-media/summary-fixture";
import { rowsResult } from "../../tests/client/query-result-fixture";
import { renderMediaScreenBody } from "../../tests/client/screen-fixture";
import { testMediaCopy } from "../../tests/client/test-text";
import { videoGameOverviewRails, videoGameSchema } from "../entries/video-game/screen";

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
	trailers: null,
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

afterEach(() => {
	document.body.innerHTML = "";
});

describe("video game schema", () => {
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

	it("renders every pace and platform release the providers recorded", () => {
		const { unmount, container } = renderBody();

		expect(container.textContent).toContain("Time to beat");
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
});
