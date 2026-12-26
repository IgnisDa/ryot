import { describe, expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";

import {
	draft,
	episodeAt,
	flat,
	loaded,
	manga,
	pages,
	positional,
	TODAY,
	ZONE,
} from "../../../tests/client/activity-log/draft-fixture";
import { chosenWhen, initialActivityDraft, nextActivityPosition } from "./draft";
import { activityEntryDraft } from "./draft-entry";

describe("intents", () => {
	it("reopens on the last saved amount in the unit it was entered in", () => {
		expect(initialActivityDraft(flat, loaded(), TODAY)).toMatchObject({
			amount: "",
			amountUnit: "unit",
			amountOptional: true,
		});
		expect(initialActivityDraft(flat, loaded({ state: "in_progress" }), TODAY)).toMatchObject({
			amount: "",
			intent: "progress",
			amountOptional: false,
		});
		expect(initialActivityDraft(flat, loaded({ progressPercent: 42.4 }), TODAY)).toMatchObject({
			amount: "42.4",
			amountUnit: "percent",
		});
		expect(
			initialActivityDraft(
				pages,
				loaded({ pages: 576, progressPercent: 20.83, position: { position: 120, unit: "pages" } }),
				TODAY,
			),
		).toMatchObject({ amount: "120", amountUnit: "unit" });
		expect(initialActivityDraft(positional, loaded(), TODAY).position).toBe(1);
		expect(
			initialActivityDraft(positional, loaded({ episodes: 28, position: episodeAt(12) }), TODAY)
				.position,
		).toBe(13);
		expect(
			initialActivityDraft(positional, loaded({ episodes: 28, position: episodeAt(28) }), TODAY)
				.position,
		).toBe(28);
	});

	it("shows a long percentage to two decimals", () => {
		expect(initialActivityDraft(flat, loaded({ progressPercent: 100 / 3 }), TODAY).amount).toBe(
			"33.33",
		);
	});

	it("saves Yesterday as a finish on the day before, across a month boundary", () => {
		const chosen = draft({ startedDay: "2026-10-01", ...chosenWhen("yesterday", "2026-11-01") });
		expect(
			activityEntryDraft({
				logger: flat,
				draft: chosen,
				timeZone: ZONE,
				entityId: "movie",
				context: loaded(),
				episodeEntityIds: [],
			}),
		).toMatchObject({ kind: "complete", when: { kind: "day", finishedOn: "2026-10-31" } });
		expect(chosen.startedDay).toBe("");
	});

	it("defaults manga to the latest unit and caps the next entry at that unit's total", () => {
		expect(
			initialActivityDraft(
				manga,
				loaded({ volumes: 12, chapters: 200, position: { position: 4, unit: "volumes" } }),
				TODAY,
			),
		).toMatchObject({ position: 5, positionUnit: "volumes" });
		expect(
			initialActivityDraft(
				manga,
				loaded({ volumes: 12, position: { position: 12, unit: "volumes" } }),
				TODAY,
			),
		).toMatchObject({ position: 12, positionUnit: "volumes" });
		expect(initialActivityDraft(manga, loaded({ chapters: 200 }), TODAY)).toMatchObject({
			position: 1,
			positionUnit: "chapters",
		});
		expect(
			nextActivityPosition(
				loaded({ chapters: 200, position: { position: 4, unit: "volumes" } }),
				"chapters",
			),
		).toBe(1);
	});
});
