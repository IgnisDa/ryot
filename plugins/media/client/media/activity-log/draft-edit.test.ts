import { describe, expect } from "bun:test";

import type { Schema } from "@ryot-io/plugin-kit/effect";
import { EntityId, EventId } from "@ryot-io/plugin-kit/schema";
import { toDateTimeInput } from "@ryot-io/plugin-ui-sdk/datetime";
import { it } from "@voila.dev/effect-bun-test";

import type { MediaActivityProfile } from "../../../shared/media-activity-profiles";
import {
	flat,
	loaded,
	manga,
	noon,
	positional,
	submittedAt,
	TODAY,
	ZONE,
} from "../../../tests/client/activity-log/draft-fixture";
import { type ActivityDraft, removeActivityTime } from "./draft";
import { activityEditDraft, activityEditPatch } from "./draft-edit";

const stored = (properties: Record<string, Schema.Json>, entityId = "entity-1") => ({
	properties,
	occurredAt: noon(10),
	sessionEntityId: null,
	id: EventId.make("event-1"),
	entityId: EntityId.make(entityId),
});

const edit = (input: {
	readonly schemaSlug?: string;
	readonly logger?: MediaActivityProfile;
	readonly change: Partial<ActivityDraft>;
	readonly record: ReturnType<typeof stored>;
	readonly intent: "episode" | "finished" | "progress";
}) => {
	const logger = input.logger ?? flat;
	const target = loaded(input.schemaSlug === undefined ? {} : { schemaSlug: input.schemaSlug });
	const initial = activityEditDraft({
		logger,
		today: TODAY,
		timeZone: ZONE,
		context: target,
		ref: input.record,
		intent: input.intent,
	});
	return activityEditPatch({
		logger,
		initial,
		context: target,
		ref: input.record,
		submittedAt: submittedAt(9),
		draft: { ...initial, ...input.change },
	});
};

describe("activity edits", () => {
	it("keeps a long stored percentage when the amount is left alone", () => {
		const record = stored({ progressPercent: 100 / 3 });
		expect(edit({ record, change: {}, intent: "progress" })).toBeUndefined();
	});

	it("edits independent item identity while retaining fractional time and date precision", () => {
		const record = stored({
			timeSpent: 61.25,
			sourceRun: "original",
			calendarDate: "2026-10-09",
			position: { volume: 2, position: 12.5, unit: "chapters" },
		});
		const initial = activityEditDraft({
			ref: record,
			today: TODAY,
			timeZone: ZONE,
			intent: "finished",
			logger: positional,
			context: loaded({ schemaSlug: "manga" }),
		});
		expect(initial).toMatchObject({
			hours: "1",
			minutes: "1.25",
			finishedDay: "2026-10-09",
			item: { volume: 2, position: 12.5, unit: "chapters" },
		});
		expect(
			edit({
				record,
				intent: "finished",
				logger: positional,
				schemaSlug: "manga",
				change: { item: { position: 3.5, unit: "volumes" } },
			}),
		).toEqual({ position: { position: 3.5, unit: "volumes" } });
		expect(edit({ record, intent: "finished", change: { minutes: "1.75" } })).toEqual({
			details: { timeSpent: 61.75 },
		});
	});
	it("sends nothing when the draft still matches the stored record", () => {
		expect(
			edit({
				change: {},
				intent: "finished",
				record: stored({ timeSpent: 95, consumedOn: ["Plex"] }),
			}),
		).toBeUndefined();
	});

	it("marks the date unknown and sends the stored day when only the start day moves", () => {
		expect(edit({ intent: "finished", record: stored({}), change: { when: "unknown" } })).toEqual({
			when: { kind: "unknown" },
		});
		expect(
			edit({
				intent: "progress",
				change: { startedDay: "2026-10-08" },
				record: stored({ calendarDate: "2026-10-10" }),
			}),
		).toEqual({ when: { kind: "day", startedOn: "2026-10-08", finishedOn: "2026-10-10" } });
	});

	it("opens an exact instant with its time and keeps the start on progress edits", () => {
		const record = stored({ startedOn: "2026-10-08T06:00:00.000Z" });
		const initial = activityEditDraft({
			ref: record,
			today: TODAY,
			logger: flat,
			timeZone: ZONE,
			context: loaded(),
			intent: "progress",
		});
		expect(initial.time).toEqual({
			timeZone: ZONE,
			finished: { original: noon(10), value: toDateTimeInput(noon(10), ZONE) },
			started: { value: "2026-10-08T06:00", original: "2026-10-08T06:00:00.000Z" },
		});
		const time = initial.time;
		if (time === null) {
			throw new Error("Expected an exact time");
		}
		expect(
			edit({
				record,
				intent: "progress",
				change: { time: { ...time, finished: { value: "2026-10-10T18:30" } } },
			}),
		).toEqual({
			when: {
				kind: "time",
				startedOn: "2026-10-08T06:00:00.000Z",
				finishedOn: "2026-10-10T18:30:00.000Z",
			},
		});
		expect(edit({ record, intent: "progress", change: removeActivityTime(initial) })).toMatchObject(
			{
				when: {
					kind: "day",
					startedOn: "2026-10-08",
					finishedOn: toDateTimeInput(noon(10), ZONE).slice(0, 10),
				},
			},
		);
	});

	it("clears a source and a time spent that were emptied", () => {
		expect(
			edit({
				intent: "finished",
				change: { hours: "", minutes: "", consumedOn: [] },
				record: stored({ timeSpent: 95, consumedOn: ["Plex"] }),
			}),
		).toEqual({ details: { timeSpent: null, consumedOn: null } });
	});

	it("edits a percent, or a position on positional media", () => {
		expect(
			edit({ intent: "progress", change: { amount: "" }, record: stored({ progressPercent: 40 }) }),
		).toEqual({ progressPercent: null });
		expect(
			edit({
				intent: "progress",
				logger: positional,
				schemaSlug: "anime",
				change: { position: 7 },
				record: stored({ position: { position: 5, unit: "episodes" } }),
			}),
		).toEqual({ position: { position: 7, unit: "episodes" } });
		expect(
			edit({
				logger: manga,
				intent: "progress",
				schemaSlug: "manga",
				change: { position: 12.5 },
				record: stored({ position: { volume: 2, position: 12, unit: "chapters" } }),
			}),
		).toEqual({ position: { position: 12.5, unit: "chapters" } });
		expect(
			edit({
				logger: manga,
				intent: "progress",
				schemaSlug: "manga",
				change: { position: 3, positionUnit: "volumes" },
				record: stored({ position: { volume: 2, position: 12, unit: "chapters" } }),
			}),
		).toEqual({ position: { position: 3, unit: "volumes" } });
	});
});
