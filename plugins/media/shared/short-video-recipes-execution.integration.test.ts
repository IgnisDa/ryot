import { expect } from "bun:test";

import type { ReportingSelection } from "@ryot-io/contract/modules/analytics/reporting";
import { reportingArguments } from "@ryot-io/ryotql-recipes/reporting-parameters";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import {
	executeRecipe,
	insertEvents,
	libraryId,
	mediaDatabaseLayer,
	mediaReference,
	type MediaUser,
} from "../tests/media-database";
import {
	shortVideoAppsRecipe,
	shortVideoDaysRecipe,
	shortVideoRecordsRecipe,
	shortVideoTrendRecipe,
} from "./short-video-recipes";

const watched = (
	id: string,
	app: string,
	calendarDate: string,
	count: number,
	user: MediaUser = "owner",
) => ({
	id,
	user,
	slug: "short-videos",
	entityId: libraryId(user),
	properties: { app, count, calendarDate },
	occurredAt: new Date(`${calendarDate}T12:00:00Z`),
});

const may: ReportingSelection = {
	grouping: "day",
	comparison: "previous-period",
	range: { kind: "custom", endDate: "2026-05-04", startDate: "2026-05-03" },
};

layer(mediaDatabaseLayer("short_videos"), { timeout: 120_000 })("short videos", (it) => {
	it.effect("sums the records of a day for each app, by day and over a period", () =>
		Effect.gen(function* () {
			yield* insertEvents([
				watched("synced", "YouTube", "2026-05-03", 10),
				watched("synced-later", "YouTube", "2026-05-03", 5),
				watched("tiktok", "TikTok", "2026-05-03", 40),
				watched("today", "YouTube", "2026-05-04", 1),
				watched("before", "YouTube", "2026-05-02", 8),
				watched("someone-else", "Instagram", "2026-05-03", 99, "other"),
			]);
			const days = yield* executeRecipe("owner", shortVideoDaysRecipe(mediaReference), {});
			expect(days.items).toEqual([
				{ count: 1, app: "YouTube", date: "2026-05-04" },
				{ count: 40, app: "TikTok", date: "2026-05-03" },
				{ count: 15, app: "YouTube", date: "2026-05-03" },
				{ count: 8, app: "YouTube", date: "2026-05-02" },
			]);
			const one = yield* executeRecipe("owner", shortVideoDaysRecipe(mediaReference), {
				dates: ["2026-05-02"],
			});
			expect(one.items).toHaveLength(1);
			expect(yield* executeRecipe("owner", shortVideoAppsRecipe(mediaReference), {})).toEqual([
				"TikTok",
				"YouTube",
			]);
			const records = yield* executeRecipe("owner", shortVideoRecordsRecipe(mediaReference), {
				app: "YouTube",
				date: "2026-05-03",
			});
			expect(records.items.map(({ id }) => id)).toEqual(["synced", "synced-later"]);
			const period = reportingArguments(may);
			expect(yield* executeRecipe("owner", shortVideoTrendRecipe(mediaReference), period)).toEqual({
				previous: [{ count: 8, at: "2026-05-02" }],
				current: [
					{ count: 55, at: "2026-05-03" },
					{ count: 1, at: "2026-05-04" },
				],
			});
			const tiktok = yield* executeRecipe("owner", shortVideoTrendRecipe(mediaReference), {
				...period,
				app: "TikTok",
			});
			expect(tiktok).toEqual({ previous: [], current: [{ count: 40, at: "2026-05-03" }] });
		}),
	);
});
