import { describe, expect, test } from "bun:test";

import { testFormatters } from "@ryot-app/kernel-messages/testing";
import { Result, Schema } from "@ryot-app/plugin-kit/effect";
import { EntityId, EventId } from "@ryot-app/plugin-kit/schema";
import { toDateTimeInput } from "@ryot-app/plugin-ui-sdk/datetime";
import { bindRecipe } from "@ryot-app/ryotql-recipes/test-utils";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { mediaActivityLogContextRecipe } from "../../../shared/activity-log-recipes";
import { mediaActivityPatchableKeys } from "../../../shared/media-activity-fields";
import {
	MediaActivityLogInput,
	MediaActivityUpdateInput,
} from "../../../shared/media-activity-operations";
import { catalogMessage } from "../../../shared/messages.generated";
import { contextTarget } from "../../../tests/client/activity-log/fixtures";
import { rowsResult } from "../../../tests/client/query-result-fixture";
import { testMediaCopy, testMediaText } from "../../../tests/client/test-text";
import {
	activityCopyLabels,
	type ActivityDraft,
	activityDraftErrors,
	activityEditDraft,
	activityEditPatch,
	activityEntryDraft,
	activityIntents,
	activityLogInput,
	activityQuickAction,
	activityRuntimeHint,
	activityStatusNote,
	addActivityTime,
	backfillSummary,
	convertedAmount,
	defaultSeasonNumber,
	eventPrecondition,
	initialActivityDraft,
	type MediaActivityLogger,
	nextActivityPosition,
	removeActivityTime,
	resolveActivityWhen,
	selectedEpisode,
} from "./state";

const copy = { verb: "watch", kind: "movie" } as const;

const flat: MediaActivityLogger = { copy, family: "flat", progressUnit: { field: "runtime" } };
const pages: MediaActivityLogger = {
	family: "flat",
	progressUnit: { field: "pages" },
	copy: { verb: "read", kind: "book" },
};
const positional: MediaActivityLogger = { copy, units: ["episodes"], family: "positional" };
const manga: MediaActivityLogger = {
	family: "positional",
	units: ["chapters", "volumes"],
	copy: { verb: "read", kind: "manga" },
};
const show: MediaActivityLogger = { copy, family: "show" };
const podcast: MediaActivityLogger = { copy, family: "podcast" };

const noRecentValues = (limit: number) => ({
	items: [],
	type: "aggregate",
	pageInfo: { limit, hasMore: false, nextCursor: null },
});

const context = (overrides: Record<string, unknown> = {}) =>
	Result.getOrThrow(
		bindRecipe(mediaActivityLogContextRecipe({ reference: { kind: "self" } }), {
			entityId: "entity-1",
		}).decode({
			data: {
				recentPlatforms: noRecentValues(5),
				recentConsumedOn: noRecentValues(5),
				entityPlatforms: noRecentValues(10),
				entityConsumedOn: noRecentValues(10),
				target: rowsResult([contextTarget(overrides)], {
					limit: 1,
					hasMore: false,
					nextCursor: null,
				}),
			},
		}),
	);

const loaded = (overrides: Record<string, unknown> = {}) => {
	const value = context(overrides);
	if (value === null) {
		throw new Error("Expected a context");
	}
	return value;
};

const TODAY = "2026-10-20";
const ZONE = "UTC";
const episodeAt = (position: number) => ({ position, unit: "episodes" });
const submittedAt = (hour: number) => new Date(2026, 9, 20, hour, 15).toISOString();
const noon = (day: number) => new Date(2026, 9, day, 12).toISOString();

const draft = (overrides: Partial<ActivityDraft> = {}): ActivityDraft => ({
	...initialActivityDraft(flat, loaded(), TODAY),
	...overrides,
});

const order = (logger: MediaActivityLogger): string[] =>
	activityIntents(testMediaText, logger).map(({ label }): string => label);

describe("intents", () => {
	it("orders intents per family and defaults to the first", () => {
		expect(order(flat)).toEqual(["Finished", "Progress", "Status"]);
		expect(order(positional)).toEqual(["Progress", "Finished", "Status"]);
		expect(order(show)).toEqual(["Episode", "Status"]);
		expect(order(podcast)).toEqual(["Episode", "Status"]);
		expect(initialActivityDraft(flat, loaded(), TODAY).intent).toBe("finished");
		expect(initialActivityDraft(positional, loaded(), TODAY).intent).toBe("progress");
		expect(initialActivityDraft(show, loaded(), TODAY).intent).toBe("episode");
	});

	it("defaults progress from the entity's current state", () => {
		expect(initialActivityDraft(flat, loaded(), TODAY)).toMatchObject({
			amount: "30",
			amountUnit: "percent",
			progressMode: "started",
		});
		expect(initialActivityDraft(flat, loaded({ progressPercent: 42.4 }), TODAY)).toMatchObject({
			amount: "42",
			progressMode: "amount",
		});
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

	it("defaults the status to the first one the entity is not already in", () => {
		expect(initialActivityDraft(flat, loaded(), TODAY).status).toBe("backlog");
		expect(initialActivityDraft(flat, loaded({ state: "backlog" }), TODAY).status).toBe("on_hold");
	});
});

describe("picked dates", () => {
	it("preserves today's calendar date without inventing a time", () => {
		const at = submittedAt(9);
		expect(
			resolveActivityWhen({ kind: "date", startedDay: TODAY, finishedDay: TODAY }, at),
		).toEqual({
			kind: "date",
			calendarDate: TODAY,
			startedOn: "2026-10-20T00:00:00.000Z",
			finishedOn: "2026-10-20T00:00:00.000Z",
		});
	});

	it("preserves past calendar dates with UTC storage anchors", () => {
		const at = submittedAt(9);
		expect(
			resolveActivityWhen(
				{ kind: "date", startedDay: "2026-10-17", finishedDay: "2026-10-19" },
				at,
			),
		).toEqual({
			kind: "date",
			calendarDate: "2026-10-19",
			startedOn: "2026-10-17T00:00:00.000Z",
			finishedOn: "2026-10-19T00:00:00.000Z",
		});
		expect(
			resolveActivityWhen(
				{ kind: "date", startedDay: "2026-10-19", finishedDay: "2026-10-19" },
				at,
			),
		).toEqual({
			kind: "date",
			calendarDate: "2026-10-19",
			startedOn: "2026-10-19T00:00:00.000Z",
			finishedOn: "2026-10-19T00:00:00.000Z",
		});
		expect(resolveActivityWhen({ kind: "date", finishedDay: "2026-10-19" }, at)).toEqual({
			kind: "date",
			calendarDate: "2026-10-19",
			finishedOn: "2026-10-19T00:00:00.000Z",
		});
	});

	it("passes now and unknown through", () => {
		expect(resolveActivityWhen({ kind: "now" }, submittedAt(9))).toEqual({ kind: "now" });
		expect(resolveActivityWhen({ kind: "unknown" }, submittedAt(9))).toEqual({ kind: "unknown" });
	});

	it("builds an input the operation accepts at any time of day, and rejects later days", () => {
		const accepted = (hour: number, finishedDay: string, startedDay?: string) =>
			Schema.decodeResult(MediaActivityLogInput)(
				activityLogInput(
					{
						kind: "complete",
						entityId: "entity-1",
						when: {
							finishedDay,
							kind: "date",
							...(startedDay === undefined ? {} : { startedDay }),
						},
					},
					{ submissionId: "submission-1", submittedAt: submittedAt(hour) },
				),
			)._tag === "Success";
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
					when: { kind: "date", finishedOn: noon(20) },
				},
			})._tag,
		).toBe("Failure");
	});
});

const errors = (value: ActivityDraft, logger: MediaActivityLogger = flat, extra = {}) =>
	activityDraftErrors({
		logger,
		draft: value,
		today: TODAY,
		text: testMediaText,
		context: loaded(extra),
	});

const timedDraft = (finished: string, started = "") =>
	draft({
		when: "date",
		intent: "progress",
		time: { timeZone: ZONE, started: { value: started }, finished: { value: finished } },
	});

describe("validation", () => {
	it("accepts the defaults", () => {
		expect(errors(draft())).toEqual({});
	});

	it("requires a real, non-future finish day and an ordered start", () => {
		expect(errors(draft({ when: "date", finishedDay: "" })).when).toBeDefined();
		expect(errors(draft({ when: "date", finishedDay: "2026-02-31" })).when).toBeDefined();
		expect(errors(draft({ when: "date", finishedDay: "2026-10-21" })).when).toBe(
			"That day is in the future.",
		);
		expect(
			errors(draft({ when: "date", startedDay: "2026-10-11", finishedDay: "2026-10-10" })).when,
		).toBeDefined();
		expect(
			errors(draft({ when: "date", startedDay: "nope", finishedDay: "2026-10-10" })).when,
		).toBeDefined();
		expect(
			errors(draft({ when: "date", startedDay: "2026-10-10", finishedDay: "2026-10-10" })),
		).toEqual({});
		expect(errors(draft({ when: "date", finishedDay: "" }), flat).when).toBeDefined();
		expect(errors(draft({ when: "unknown", finishedDay: "" }))).toEqual({});
	});

	it("ignores a stale start on the episode intent", () => {
		expect(
			errors(
				draft({ when: "date", intent: "episode", startedDay: "nope", finishedDay: "2026-10-10" }),
				show,
			),
		).toEqual({});
	});

	it("blocks setting the status the entity already has", () => {
		const status = draft({ intent: "status", status: "backlog" });
		expect(errors(status, flat, { state: "backlog" }).status).toBe("It already has this status.");
		expect(errors({ ...status, status: "dropped" }, flat, { state: "backlog" })).toEqual({});
	});

	it("bounds percent, position, time and source", () => {
		const progress = draft({ intent: "progress", progressMode: "amount" });
		expect(errors({ ...progress, amount: "0" }).percent).toBeDefined();
		expect(errors({ ...progress, amount: "101" }).percent).toBeDefined();
		expect(errors({ ...progress, amount: "x" }).percent).toBeDefined();
		expect(errors({ ...progress, amount: "100" })).toEqual({});
		expect(errors({ ...progress, amount: "x", progressMode: "started" })).toEqual({});
		const minutes = { ...progress, amountUnit: "unit" as const };
		expect(errors({ ...minutes, amount: "171" }, flat, { runtime: 170 }).percent).toBe(
			"Enter minutes above 0 and up to 170.",
		);
		expect(errors({ ...minutes, amount: "170" }, flat, { runtime: 170 })).toEqual({});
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
		const exact = draft({ intent: "progress", amountUnit: "unit", progressMode: "amount" });
		for (const amount of ["0", "12.5", "250"]) {
			expect(errors({ ...exact, amount }, pages, { pages: null })).toEqual({});
		}
		expect(errors({ ...exact, amount: "250" }, pages, { pages: 100 })).toEqual({});
		for (const amount of ["", "-1", "NaN", "Infinity", "-Infinity"]) {
			expect(errors({ ...exact, amount }, pages, { pages: null }).percent).toBe(
				"Enter a nonnegative page amount.",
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

const entry = (
	value: Partial<ActivityDraft>,
	logger: MediaActivityLogger = flat,
	episodeEntityIds: readonly string[] = [],
	extra: Record<string, unknown> = {},
) =>
	activityEntryDraft({
		logger,
		episodeEntityIds,
		draft: draft(value),
		entityId: "entity-1",
		context: loaded(extra),
	});

describe("entries", () => {
	it("builds Finished with sources and time", () => {
		expect(entry({})).toEqual({ kind: "complete", entityId: "entity-1", when: { kind: "now" } });
		expect(entry({ hours: "1", minutes: "5", when: "unknown", consumedOn: ["Plex"] })).toEqual({
			kind: "complete",
			entityId: "entity-1",
			when: { kind: "unknown" },
			details: { timeSpent: 65, consumedOn: ["Plex"] },
		});
		expect(
			entry({ when: "date", startedDay: "2026-10-17", finishedDay: "2026-10-19" }),
		).toMatchObject({
			when: { kind: "date", startedDay: "2026-10-17", finishedDay: "2026-10-19" },
		});
		expect(entry({ when: "date", startedDay: "", finishedDay: "2026-10-19" })).toMatchObject({
			when: { kind: "date", finishedDay: "2026-10-19" },
		});
	});

	it("builds flat progress with and without a percent", () => {
		expect(entry({ intent: "progress", progressMode: "started" })).toEqual({
			kind: "progress",
			entityId: "entity-1",
			when: { kind: "now" },
		});
		expect(entry({ amount: "42.5", intent: "progress", progressMode: "amount" })).toEqual({
			kind: "progress",
			entityId: "entity-1",
			when: { kind: "now" },
			progressPercent: 42.5,
		});
	});

	test.each([
		["2026-10-20T00:15:00+14:00", "2026-10-19T10:15:00.000Z"],
		["2026-10-20T23:15:00-12:00", "2026-10-20T00:00:00.000Z"],
	])("keeps a picked progress day across the UTC boundary at %s", (at, finishedOn) => {
		const input = activityLogInput(
			entry({
				when: "date",
				amount: "42.5",
				intent: "progress",
				finishedDay: TODAY,
				progressMode: "amount",
				startedDay: "2026-10-01",
			}),
			{ submittedAt: at, submissionId: "submission-1" },
		);
		expect(input).toEqual({
			submittedAt: at,
			submissionId: "submission-1",
			entry: {
				kind: "progress",
				entityId: "entity-1",
				progressPercent: 42.5,
				when: {
					finishedOn,
					kind: "date",
					calendarDate: TODAY,
					startedOn: "2026-10-01T00:00:00.000Z",
				},
			},
		});
	});

	it("writes an added time of day as an exact instant without a calendar date", () => {
		const base = draft({ when: "date", intent: "progress", finishedDay: "2026-10-19" });
		const timed = { ...base, ...addActivityTime(base, Date.parse("2026-10-20T07:45:00Z"), ZONE) };
		expect(timed.time?.finished.value).toBe("2026-10-19T07:45");
		const input = activityLogInput(
			activityEntryDraft({
				logger: flat,
				context: loaded(),
				entityId: "entity-1",
				episodeEntityIds: [],
				draft: {
					...timed,
					time: {
						timeZone: "Asia/Kolkata",
						started: { value: "2026-10-18T22:00" },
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
				kind: "date",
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

	it("sends a unit amount as the same percent", () => {
		expect(
			entry(
				{ amount: "85", amountUnit: "unit", intent: "progress", progressMode: "amount" },
				flat,
				[],
				{ runtime: 170 },
			),
		).toEqual({
			kind: "progress",
			progressPercent: 50,
			entityId: "entity-1",
			when: { kind: "now" },
		});
	});

	it("sends exact pages, including zero and fractional amounts", () => {
		for (const amount of ["0", "12.5"]) {
			expect(
				entry(
					{ amount, amountUnit: "unit", intent: "progress", progressMode: "amount" },
					pages,
					[],
					{ pages: null },
				),
			).toEqual({
				kind: "progress",
				entityId: "entity-1",
				when: { kind: "now" },
				progressPages: Number(amount),
			});
		}
	});

	it("builds positional progress with a position and no percent", () => {
		expect(
			entry({ position: 13, intent: "progress", consumedOn: ["Crunchyroll"] }, positional),
		).toEqual({
			kind: "progress",
			entityId: "entity-1",
			when: { kind: "now" },
			details: { consumedOn: ["Crunchyroll"] },
			position: { position: 13, unit: "episodes" },
		});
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
			details: { consumedOn: ["Plex"] },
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
			when: { kind: "date", finishedDay: "2026-10-19" },
		});
	});

	it("stamps submission fields and resolves dates once", () => {
		const input = activityLogInput(entry({ when: "date", startedDay: TODAY, finishedDay: TODAY }), {
			submittedAt: submittedAt(9),
			submissionId: "submission-1",
		});
		expect(input).toEqual({
			submittedAt: submittedAt(9),
			submissionId: "submission-1",
			entry: {
				kind: "complete",
				entityId: "entity-1",
				when: {
					kind: "date",
					calendarDate: TODAY,
					startedOn: "2026-10-20T00:00:00.000Z",
					finishedOn: "2026-10-20T00:00:00.000Z",
				},
			},
		});
	});
});

const labels = (value: ActivityDraft, logger: MediaActivityLogger = flat, count = 1) => {
	const labelled = activityCopyLabels({
		logger,
		name: "Heat",
		draft: value,
		context: loaded(),
		text: testMediaText,
		episodeCount: count,
		episodeCode: {
			text: "S2·E5",
			message: catalogMessage("log.episode-code-seasonal", { season: 2, episode: 5 }),
		},
	});
	const success: string = testMediaCopy.local(labelled.success);
	return { ...labelled, success };
};

const quickAction = (...input: Parameters<typeof activityQuickAction>) => {
	const action = activityQuickAction(...input);
	if (action === null) {
		return null;
	}
	const success: string = testMediaCopy.local(action.success);
	return { ...action, success };
};

describe("episodes and copy", () => {
	it("defaults the season to the next-up season, else the first regular one", () => {
		const seasons = [
			{ id: "s0", seasonNumber: 0, name: "Specials" },
			{ id: "s1", seasonNumber: 1, name: "Season 1" },
			{ id: "s2", seasonNumber: 2, name: "Season 2" },
		];
		const nextUp = { id: "e", name: "E", seasonNumber: 2, episodeNumber: 5 };
		expect(defaultSeasonNumber({ nextUp, seasons })).toBe(2);
		expect(
			defaultSeasonNumber({ seasons: seasons.slice(1, 2), nextUp: { seasonNumber: 125 } }),
		).toBe(125);
		expect(defaultSeasonNumber({ seasons, nextUp: null })).toBe(1);
		expect(defaultSeasonNumber({ nextUp: null, seasons: seasons.slice(0, 1) })).toBe(0);
		expect(defaultSeasonNumber({ seasons: [], nextUp: null })).toBeUndefined();
	});

	it("selects the explicit choice, then next-up for its season, then the first listed", () => {
		const choices = [
			{ id: "a", name: "A", seasonNumber: 1, episodeNumber: 1, state: "complete" as const },
			{ id: "b", name: "B", seasonNumber: 1, episodeNumber: 2, state: "untracked" as const },
		];
		const nextUp = { id: "b", name: "B", seasonNumber: 1, episodeNumber: 2 };
		const pick = (selectedId: string | undefined, season: null | number, up = nextUp) =>
			selectedEpisode({ choices, nextUp: up, selectedId, initial: undefined, seasonNumber: season })
				?.id;
		expect(pick("a", 1)).toBe("a");
		expect(pick(undefined, 1)).toBe("b");
		expect(pick(undefined, 2)).toBe("a");
		expect(
			selectedEpisode({
				nextUp,
				choices: [],
				seasonNumber: 1,
				initial: undefined,
				selectedId: undefined,
			}),
		).toMatchObject({ id: "b", seasonNumber: 1, state: "untracked" });
	});

	it("keeps an initial episode selected when it is not among the listed choices", () => {
		const initial = {
			id: "z",
			name: "Z",
			seasonNumber: 2,
			episodeNumber: 9,
			state: "complete" as const,
		};
		const nextUp = { id: "b", name: "B", seasonNumber: 1, episodeNumber: 2 };
		expect(
			selectedEpisode({ nextUp, initial, choices: [], seasonNumber: 2, selectedId: "z" }),
		).toEqual(initial);
		expect(
			selectedEpisode({ nextUp, initial, choices: [], seasonNumber: 2, selectedId: undefined }),
		).toBeUndefined();
	});

	it("summarises earlier episodes with codes and a remainder", () => {
		const earlier = [3, 4, 5, 6, 7].map((episodeNumber) => ({ episodeNumber, seasonNumber: 2 }));
		const several: unknown = backfillSummary(testMediaText, testFormatters, show, earlier);
		const single: unknown = backfillSummary(
			testMediaText,
			testFormatters,
			podcast,
			earlier.slice(0, 1),
		);
		expect(several).toEqual({
			label: "Also mark 5 earlier unwatched episodes",
			detail: "S2·E3, S2·E4, S2·E5 and 2 more · specials never included",
		});
		expect(single).toEqual({
			detail: "Episode 3 · specials never included",
			label: "Also mark 1 earlier unwatched episode",
		});
	});

	it("labels submit and success per intent", () => {
		const finished: unknown = labels(draft());
		expect(finished).toEqual({
			offerReview: true,
			submit: "Mark as watched",
			success: "Heat marked as watched.",
		});
		expect<string>(labels(draft({ when: "unknown" })).success).toBe(
			"Heat marked as watched (date unknown).",
		);
		expect(labels(draft({ intent: "progress", progressMode: "started" }))).toMatchObject({
			submit: "Start watching",
			success: "Marked as watching.",
		});
		expect(
			labels(draft({ amount: "40", intent: "progress", progressMode: "amount" })),
		).toMatchObject({ submit: "Save progress", success: "Progress saved at 40%." });
		expect<string>(labels(draft({ position: 13, intent: "progress" }), positional).success).toBe(
			"Now watched through episode 13.",
		);
		expect(labels(draft({ intent: "episode" }), show)).toMatchObject({
			submit: "Mark S2·E5 watched",
			success: "S2·E5 marked watched.",
		});
		expect(labels(draft({ intent: "episode" }), show, 4)).toMatchObject({
			submit: "Mark 4 episodes watched",
			success: "4 episodes marked watched.",
		});
		expect(labels(draft({ intent: "status", status: "on_hold" }))).toMatchObject({
			submit: "Put on hold",
			success: "Put on hold.",
		});
	});

	it("explains what a status keeps", () => {
		expect<string | undefined>(
			activityStatusNote(testMediaText, flat, loaded({ progressPercent: 42 })),
		).toBe("Keeps your progress at 42%.");
		expect<string | undefined>(activityStatusNote(testMediaText, flat, loaded())).toBeUndefined();
		expect<string | undefined>(
			activityStatusNote(testMediaText, positional, loaded({ position: episodeAt(113) })),
		).toBe("Keeps your place at episode 113.");
		expect<string | undefined>(activityStatusNote(testMediaText, show, loaded())).toBe(
			"Episodes you have already marked stay as they are.",
		);
	});

	it("keeps the amount's meaning when switching units", () => {
		expect(convertedAmount(draft({ amount: "50" }), "unit", 170)).toBe("85");
		expect(convertedAmount(draft({ amount: "85", amountUnit: "unit" }), "percent", 170)).toBe("50");
		expect(convertedAmount(draft({ amount: "x" }), "unit", 170)).toBe("x");
	});

	it("hints the runtime only when known", () => {
		expect<string>(activityRuntimeHint(testMediaText, testFormatters, 170)).toBe(
			"Leave empty to use the runtime (2h 50m).",
		);
		expect<string>(activityRuntimeHint(testMediaText, testFormatters, null)).toBe(
			"Leave empty if you don't know.",
		);
	});
});

const episodes = (seasonNumber: null | number) => ({
	pageInfo: { limit: 1, hasMore: false },
	items: [{ id: "next", name: "Five", seasonNumber, episodeNumber: 5 }],
});

describe("quick actions", () => {
	const anime: MediaActivityLogger = positional;

	it("marks the next-up show episode watched now", () => {
		expect(quickAction(testMediaText, show, loaded({ showNextUp: episodes(2) }))).toEqual({
			success: "S2·E5 watched.",
			label: "Mark S2·E5 watched",
			entry: {
				kind: "episodes",
				when: { kind: "now" },
				parentEntityId: "entity-1",
				episodeEntityIds: ["next"],
			},
		});
	});

	it("offers nothing for a show with no next-up episode", () => {
		expect(quickAction(testMediaText, show, loaded())).toBeNull();
	});

	it("marks the next-up podcast episode listened", () => {
		const listened = { ...podcast, copy: { ...copy, verb: "listen" } } as const;
		expect(
			quickAction(testMediaText, listened, loaded({ podcastNextUp: episodes(null) })),
		).toMatchObject({
			success: "Episode 5 listened.",
			label: "Mark Episode 5 listened",
			entry: { episodeEntityIds: ["next"] },
		});
	});

	it("logs episode 1 for an anime with no position", () => {
		expect(quickAction(testMediaText, anime, loaded({ episodes: 12 }))).toEqual({
			success: "Episode 1 watched.",
			label: "Mark episode 1 watched",
			entry: {
				kind: "progress",
				entityId: "entity-1",
				position: { position: 1, unit: "episodes" },
			},
		});
	});

	it("advances an anime mid-way and when the total is unknown", () => {
		expect(
			quickAction(testMediaText, anime, loaded({ episodes: 28, position: episodeAt(12) })),
		).toMatchObject({ label: "Mark episode 13 watched", entry: { position: { position: 13 } } });
		expect(quickAction(testMediaText, anime, loaded({ position: episodeAt(12) }))).toMatchObject({
			entry: { position: { position: 13 } },
		});
	});

	it("offers nothing for an anime at its total or marked complete", () => {
		expect(
			quickAction(testMediaText, anime, loaded({ episodes: 28, position: episodeAt(28) })),
		).toBeNull();
		expect(
			quickAction(
				testMediaText,
				anime,
				loaded({ episodes: 28, state: "complete", position: episodeAt(3) }),
			),
		).toBeNull();
	});

	it("labels manga chapters as read", () => {
		expect(
			quickAction(
				testMediaText,
				manga,
				loaded({ chapters: 200, position: { position: 113, unit: "chapters" } }),
			),
		).toMatchObject({
			success: "Chapter 114 read.",
			label: "Mark chapter 114 read",
			entry: { position: { position: 114, unit: "chapters" } },
		});
	});

	it("advances a volume-only manga by volume up to its volume total", () => {
		expect(
			quickAction(
				testMediaText,
				manga,
				loaded({ volumes: 10, chapters: 200, position: { position: 3, unit: "volumes" } }),
			),
		).toMatchObject({
			success: "Volume 4 read.",
			entry: { position: { position: 4, unit: "volumes" } },
		});
		expect(
			quickAction(
				testMediaText,
				manga,
				loaded({ volumes: 10, position: { position: 10, unit: "volumes" } }),
			),
		).toBeNull();
	});

	it("never offers a quick action for flat media", () => {
		expect(quickAction(testMediaText, flat, loaded({ runtime: 120 }))).toBeNull();
	});
});

const stored = (properties: Record<string, Schema.Json>, entityId = "entity-1") => ({
	properties,
	occurredAt: noon(10),
	sessionEntityId: null,
	id: EventId.make("event-1"),
	entityId: EntityId.make(entityId),
});

const edit = (input: {
	readonly schemaSlug?: string;
	readonly logger?: MediaActivityLogger;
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

	it("marks the date unknown and keeps the stored day when only the start day moves", () => {
		expect(edit({ intent: "finished", record: stored({}), change: { when: "unknown" } })).toEqual({
			when: { kind: "unknown" },
		});
		expect(
			edit({
				intent: "progress",
				change: { startedDay: "2026-10-08" },
				record: stored({ calendarDate: "2026-10-10" }),
			}),
		).toEqual({
			when: {
				kind: "date",
				finishedOn: noon(10),
				calendarDate: "2026-10-10",
				startedOn: "2026-10-08T00:00:00.000Z",
			},
		});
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
				kind: "date",
				startedOn: "2026-10-08T06:00:00.000Z",
				finishedOn: "2026-10-10T18:30:00.000Z",
			},
		});
		expect(edit({ record, intent: "progress", change: removeActivityTime(initial) })).toMatchObject(
			{
				when: {
					kind: "date",
					startedOn: "2026-10-08T00:00:00.000Z",
					calendarDate: toDateTimeInput(noon(10), ZONE).slice(0, 10),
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
			edit({
				intent: "progress",
				change: { progressMode: "started" },
				record: stored({ progressPercent: 40 }),
			}),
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

	it.effect(
		"restores zero-page progress with an unknown total and encodes only a source change",
		() =>
			Effect.gen(function* () {
				const record = stored({
					progressPages: 0,
					consumedOn: ["Kindle"],
					calendarDate: "2026-10-10",
					sourceRun: "import:original",
					consumptionBasis: { unit: "pages", property: "pages" },
				});
				const target = loaded({ pages: null, schemaSlug: "book" });
				const initial = activityEditDraft({
					ref: record,
					today: TODAY,
					logger: pages,
					timeZone: ZONE,
					context: target,
					intent: "progress",
				});
				expect(initial).toMatchObject({ amount: "0", amountUnit: "unit", progressMode: "amount" });
				expect(
					activityDraftErrors({
						today: TODAY,
						logger: pages,
						draft: initial,
						context: target,
						text: testMediaText,
					}),
				).toEqual({});
				const patch = activityEditPatch({
					initial,
					ref: record,
					logger: pages,
					context: target,
					submittedAt: submittedAt(9),
					draft: { ...initial, consumedOn: ["Kindle", "Libby"] },
				});
				expect(patch).toEqual({ details: { consumedOn: ["Kindle", "Libby"] } });
				if (patch === undefined) {
					throw new Error("Expected a source patch");
				}
				const encoded = yield* Schema.encodeEffect(MediaActivityUpdateInput)({
					patch,
					eventId: record.id,
					submittedAt: submittedAt(9),
					submissionId: "submission-1",
					expected: eventPrecondition(record, mediaActivityPatchableKeys),
				});
				expect(encoded.patch).toEqual({ details: { consumedOn: ["Kindle", "Libby"] } });
				expect(encoded.expected.properties).toEqual(record.properties);
				expect(encoded.expected.absentProperties).toContain("progressPercent");
			}),
		testTimeout,
	);

	it("keeps stored pages above the current provider total editable", () => {
		const record = stored({
			progressPages: 250,
			consumptionBasis: { total: 300, unit: "pages", property: "pages" },
		});
		const target = loaded({ pages: 100, schemaSlug: "book" });
		const initial = activityEditDraft({
			ref: record,
			today: TODAY,
			logger: pages,
			timeZone: ZONE,
			context: target,
			intent: "progress",
		});
		expect(initial).toMatchObject({ amount: "250", amountUnit: "unit", progressMode: "amount" });
		expect(
			activityDraftErrors({
				today: TODAY,
				logger: pages,
				draft: initial,
				context: target,
				text: testMediaText,
			}),
		).toEqual({});
	});
});
