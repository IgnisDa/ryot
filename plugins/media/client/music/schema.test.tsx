import { afterEach, describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";
import { assert } from "@ryot-io/testing/assert";

import { musicRecipes } from "../../shared/music-recipes";
import {
	decodeFlatActivity,
	repeatedFlatActivity,
} from "../../tests/client/flat-media/activity-fixture";
import {
	decodeFlatOverview,
	FLAT_OVERVIEW_INPUT,
} from "../../tests/client/flat-media/overview-fixture";
import { decodeFlatPresentation } from "../../tests/client/flat-media/presentation-fixture";
import {
	decodeFlatSummary,
	FLAT_SUMMARY_INPUT,
} from "../../tests/client/flat-media/summary-fixture";
import { readyQueryResult } from "../../tests/client/query-result-fixture";
import { renderMediaScreenBody } from "../../tests/client/screen-fixture";
import { mountRyotClient } from "../../tests/client/test-support";
import { testMediaCopy } from "../../tests/client/test-text";
import { musicPresentationFacts, musicSchema, musicSummaryFacts } from "./schema";

const noopAdapter = { query: () => Effect.succeed({}) };

const musicSummary = (overrides: Record<string, unknown> = {}) =>
	decodeFlatSummary(
		bindRecipe(musicRecipes.summaryRecipe({ reference: FLAT_SUMMARY_INPUT.reference }), {
			entityId: FLAT_SUMMARY_INPUT.entityId,
		}),
		{ duration: 222, explicitLanguage: null, byVariousArtists: false, ...overrides },
	);
afterEach(() => {
	document.body.innerHTML = "";
});

describe("music schema", () => {
	it("lists the track length as m:ss and various artists", () => {
		expect(musicSummaryFacts(musicSummary(), testMediaCopy)).toEqual([
			{ inline: true, icon: "clock", value: "3:42", label: "Length" },
			{ value: "No", icon: "users", label: "Various artists" },
		]);
		expect(
			musicSummaryFacts(musicSummary({ duration: null, byVariousArtists: null }), testMediaCopy),
		).toEqual([]);
	});

	it("titles the credits as artists and labels and the group as an album", () => {
		const { unmount, container } = renderMediaScreenBody(
			musicSchema,
			musicSummary(),
			decodeFlatOverview(
				bindRecipe(musicRecipes.overviewRecipe({ reference: FLAT_OVERVIEW_INPUT.reference }), {
					entityId: FLAT_OVERVIEW_INPUT.entityId,
				}),
			),
		);

		expect(container.textContent).toContain("Artists & credits");
		expect(container.textContent).toContain("Labels");
		expect(container.textContent).toContain("View album");
		expect(container.textContent).not.toContain("Cast & crew");
		expect(container.textContent).not.toContain("Where to watch");
		unmount();
	});

	it("draws square art on cards and rows and hints how much was listened to", () => {
		const data = decodeFlatPresentation(musicRecipes, {
			duration: 222,
			schemaSlug: "music",
			explicitLanguage: null,
		});
		const card = mountRyotClient(
			noopAdapter,
			<musicSchema.CardContent compact data={data} entityId="media-1" />,
		);
		expect(card.container.querySelector("article > a > * > *")?.className).toContain(
			"aspect-square",
		);
		expect(card.container.textContent).toContain("42% listened");
		card.unmount();

		const row = mountRyotClient(
			noopAdapter,
			<musicSchema.RowContent compact entityId="media-1" data={{ ...data, duration: 3735 }} />,
		);
		expect(row.container.querySelector("article > a > *")?.className).toContain("h-14 w-14");
		expect(row.container.textContent).toContain("1:02:15");
		row.unmount();

		expect(musicPresentationFacts(data, testMediaCopy)).toEqual(["3:42"]);
		expect(musicPresentationFacts({ ...data, duration: null }, testMediaCopy)).toEqual([]);
		expect(musicPresentationFacts({ ...data, explicitLanguage: true }, testMediaCopy)).toEqual([
			"3:42",
			"Explicit",
		]);
	});

	it("records listens rather than watches", () => {
		const { unmount, container } = mountRyotClient(
			noopAdapter,
			<musicSchema.Activity
				compact
				entityId="media-1"
				refresh={() => undefined}
				state={musicSchema.mapActivity(readyQueryResult(repeatedFlatActivity()))}
			/>,
		);

		expect(container.querySelector('[aria-label="Listen record"]')).not.toBeNull();
		expect(container.textContent).toContain("Listens");
		expect(container.textContent).toContain("Listen 2");
		expect(container.textContent).toContain("Finished the track");
		unmount();

		const view = musicSchema.activityView(decodeFlatActivity());
		assert(view?.timeline.layout === "flat");
		expect(
			view.timeline.rows.map((row) => musicSchema.activityRowLabel(testMediaCopy, row)),
		).toContain("42% through");
	});
});
