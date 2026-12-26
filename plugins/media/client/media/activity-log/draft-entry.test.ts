import { describe, expect } from "bun:test";

import { Schema } from "@ryot-io/plugin-kit/effect";
import { TimeZone } from "@ryot-io/plugin-kit/schema";
import { it } from "@voila.dev/effect-bun-test";

import { MediaActivityLogInput } from "../../../shared/media-activity-operations";
import {
	draft,
	entry,
	flat,
	loaded,
	noon,
	pages,
	show,
	submittedAt,
	TODAY,
	ZONE,
} from "../../../tests/client/activity-log/draft-fixture";
import { addActivityTime, removeActivityTime } from "./draft";
import { activityEntryDraft, activityLogInput } from "./draft-entry";

const accepted = (hour: number, finishedDay: string, startedDay?: string) =>
	Schema.decodeResult(MediaActivityLogInput)(
		activityLogInput(
			{
				kind: "complete",
				entityId: "entity-1",
				when: {
					kind: "day",
					finishedOn: finishedDay,
					...(startedDay === undefined ? {} : { startedOn: startedDay }),
				},
			},
			{ submissionId: "submission-1", submittedAt: submittedAt(hour) },
		),
	)._tag === "Success";

describe("picked dates", () => {
	it("builds an input the operation accepts at any time of day, and rejects later days", () => {
		expect(accepted(0, TODAY, TODAY)).toBe(true);
		expect(accepted(9, TODAY, TODAY)).toBe(true);
		expect(accepted(23, TODAY, "2026-10-01")).toBe(true);
		expect(accepted(9, "2026-10-19", "2026-10-19")).toBe(true);
		expect(
			Schema.decodeResult(MediaActivityLogInput)({
				submittedAt: submittedAt(9),
				submissionId: "submission-1",
				entry: {
					kind: "complete",
					entityId: "entity-1",
					when: { kind: "time", finishedOn: noon(20) },
				},
			})._tag,
		).toBe("Failure");
	});
});

describe("entries", () => {
	it("sends a picked day as the day itself", () => {
		expect(
			entry({
				when: "date",
				amount: "42.5",
				intent: "progress",
				finishedDay: TODAY,
				amountUnit: "percent",
				startedDay: "2026-10-01",
			}),
		).toEqual({
			kind: "progress",
			entityId: "entity-1",
			progressPercent: 42.5,
			when: { kind: "day", finishedOn: TODAY, startedOn: "2026-10-01" },
		});
	});

	it("writes an added time of day as an exact instant without a calendar date", () => {
		const base = draft({ when: "date", intent: "progress", finishedDay: "2026-10-19" });
		const timed = { ...base, ...addActivityTime(base, Date.parse("2026-10-20T07:45:00Z"), ZONE) };
		expect(timed.time?.finished.value).toBe("2026-10-19T07:45");
		const input = activityLogInput(
			activityEntryDraft({
				logger: flat,
				timeZone: ZONE,
				context: loaded(),
				entityId: "entity-1",
				episodeEntityIds: [],
				draft: {
					...timed,
					time: {
						started: { value: "2026-10-18T22:00" },
						timeZone: TimeZone.make("Asia/Kolkata"),
						finished: { value: "2026-10-19T21:30" },
					},
				},
			}),
			{ submissionId: "submission-1", submittedAt: "2026-10-20T07:45:00.000Z" },
		);
		expect(input.entry).toEqual({
			kind: "progress",
			entityId: "entity-1",
			when: {
				kind: "time",
				startedOn: "2026-10-18T16:30:00.000Z",
				finishedOn: "2026-10-19T16:00:00.000Z",
			},
		});
		expect(removeActivityTime(timed)).toEqual({
			time: null,
			startedDay: "",
			finishedDay: "2026-10-19",
		});
	});

	it("sends minutes as they were entered", () => {
		expect(
			entry({ amount: "85", amountUnit: "unit", intent: "progress" }, flat, [], { runtime: 170 }),
		).toEqual({
			kind: "progress",
			entityId: "entity-1",
			when: { kind: "now" },
			position: { position: 85, unit: "minutes" },
		});
	});

	it("sends exact pages, including zero, fractional and unlisted amounts", () => {
		for (const amount of ["0", "12.5"]) {
			expect(
				entry({ amount, amountUnit: "unit", intent: "progress" }, pages, [], { pages: null }),
			).toEqual({
				kind: "progress",
				entityId: "entity-1",
				when: { kind: "now" },
				position: { unit: "pages", position: Number(amount) },
			});
		}
	});

	it("builds status and episodes", () => {
		expect(entry({ intent: "status", status: "backlog", consumedOn: ["ignored"] })).toEqual({
			kind: "status",
			status: "backlog",
			entityId: "entity-1",
		});
		expect(entry({ intent: "status", status: "dropped", consumedOn: ["Plex"] })).toEqual({
			kind: "status",
			status: "dropped",
			entityId: "entity-1",
		});
		expect(
			entry(
				{ when: "date", intent: "episode", startedDay: "2026-10-01", finishedDay: "2026-10-19" },
				show,
				["e3", "e4"],
			),
		).toEqual({
			kind: "episodes",
			parentEntityId: "entity-1",
			episodeEntityIds: ["e3", "e4"],
			when: { kind: "day", finishedOn: "2026-10-19" },
		});
	});
});
