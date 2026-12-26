import { describe, expect } from "bun:test";

import { it } from "@voila.dev/effect-bun-test";

import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import {
	draft,
	flat,
	loaded,
	manga,
	noon,
	pages,
	positional,
	show,
	timedDraft,
	TODAY,
	ZONE,
} from "../../../tests/client/activity-log/draft-fixture";
import { testMediaText } from "../../../tests/client/test-text";
import type { ActivityDraft } from "./draft";
import { activityLogErrors } from "./draft-errors";

const errors = (value: ActivityDraft, logger: MediaActivityProfile = flat, extra = {}) =>
	activityLogErrors({
		logger,
		draft: value,
		today: TODAY,
		timeZone: ZONE,
		text: testMediaText,
		context: loaded(extra),
	});

describe("validation", () => {
	it("ignores a stale start on the episode intent", () => {
		expect(
			errors(
				draft({ when: "date", intent: "episode", startedDay: "nope", finishedDay: "2026-10-10" }),
				show,
			),
		).toEqual({});
	});

	it("asks whether a finish dated before the latest progress ends that run", () => {
		const watching = { state: "in_progress", latestActivityAt: noon(20) };
		const finish = draft({ when: "date", intent: "finished", finishedDay: "2026-10-19" });
		expect(errors(finish, flat, watching)).toEqual({ incomplete: true });
		expect(errors({ ...finish, endsRun: false }, flat, watching)).toEqual({});
		expect(errors({ ...finish, finishedDay: TODAY }, flat, watching)).toEqual({});
		expect(errors(finish, flat, { ...watching, state: "complete" })).toEqual({});
	});

	it("bounds percent, position, time and source", () => {
		const progress = draft({ intent: "progress", amountUnit: "percent" });
		expect(errors({ ...progress, amount: "0" }).percent).toBeDefined();
		expect(errors({ ...progress, amount: "101" }).percent).toBeDefined();
		expect(errors({ ...progress, amount: "x" }).percent).toBeDefined();
		expect(errors({ ...progress, amount: "100" })).toEqual({});
		expect(errors({ ...progress, amount: "" })).toEqual({});
		const position = draft({ intent: "progress" });
		expect(errors({ ...position, position: 0 }, positional).position).toBeDefined();
		expect(errors({ ...position, position: undefined }, positional).position).toBeDefined();
		expect(errors({ ...position, position: 29 }, positional, { episodes: 28 }).position).toContain(
			"1 to 28",
		);
		expect(errors({ ...position, position: 28 }, positional, { episodes: 28 })).toEqual({});
		expect(errors({ ...position, position: 500 }, positional)).toEqual({});
		expect(errors({ ...position, position: 2.5 }, positional).position).toBeDefined();
		expect(errors({ ...position, position: 2.5 }, manga)).toEqual({});
		const volume = { ...position, positionUnit: "volumes" as const };
		expect(errors({ ...volume, position: 13 }, manga, { volumes: 12 }).position).toBe(
			"Enter a volume number from 1 to 12.",
		);
		expect(errors({ ...volume, position: 12 }, manga, { volumes: 12, chapters: 5 })).toEqual({});
		expect(errors(draft({ hours: "1.5" })).time).toBeDefined();
		expect(errors(draft({ minutes: "-5" })).time).toBeDefined();
	});

	it("validates exact page amounts without using the current total as a limit", () => {
		const exact = draft({ intent: "progress", amountUnit: "unit" });
		for (const amount of ["0", "12.5", "250"]) {
			expect(errors({ ...exact, amount }, pages, { pages: null })).toEqual({});
		}
		expect(errors({ ...exact, amount: "250" }, pages, { pages: 100 })).toEqual({});
		expect(errors({ ...exact, amount: "", amountOptional: false }, pages)).toEqual({
			incomplete: true,
		});
		for (const amount of ["-1", "NaN", "Infinity", "-Infinity"]) {
			expect(errors({ ...exact, amount }, pages, { pages: null }).percent).toBe(
				"Enter a number of pages.",
			);
		}
		expect(
			errors({ ...exact, amount: "101", amountUnit: "percent" }, pages, { pages: null }).percent,
		).toBe("Enter a percent above 0 and up to 100.");
	});

	it("validates an exact time and its ordered start", () => {
		expect(errors(timedDraft("2026-10-19T21:30", "2026-10-19T08:00"))).toEqual({});
		expect(errors(timedDraft("")).when).toEqual({
			namespace: "kernel",
			key: "ui.datetime.required",
		});
		expect(errors(timedDraft("2026-10-21T08:00")).when).toBe("That day is in the future.");
		expect(errors(timedDraft("2026-10-19T08:00", "2026-10-19T09:00")).when).toBe(
			"The start can't be after the finish.",
		);
	});
});
