import { Result } from "@ryot-io/plugin-kit/effect";
import { UTC } from "@ryot-io/plugin-kit/schema";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { type ActivityDraft, initialActivityDraft } from "../../../client/media/activity-log/draft";
import { activityEntryDraft } from "../../../client/media/activity-log/draft-entry";
import { mediaActivityLogContextRecipe } from "../../../shared/activity-log-recipes";
import {
	type MediaActivityProfile,
	mediaActivityProfiles,
} from "../../../shared/media-activity-profiles";
import { rowsResult } from "../query-result-fixture";
import { contextTarget } from "./fixtures";

export const flat = mediaActivityProfiles.movie;

export const pages = mediaActivityProfiles.book;

export const positional = mediaActivityProfiles.anime;

export const manga = mediaActivityProfiles.manga;

export const show = mediaActivityProfiles.show;

const noRecentValues = (limit: number) => ({
	items: [],
	type: "aggregate",
	pageInfo: { limit, hasMore: false, nextCursor: null },
});

export const context = (overrides: Record<string, unknown> = {}) =>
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

export const loaded = (overrides: Record<string, unknown> = {}) => {
	const value = context(overrides);
	if (value === null) {
		throw new Error("Expected a context");
	}
	return value;
};

export const TODAY = "2026-10-20";

export const ZONE = UTC;

export const episodeAt = (position: number) => ({ position, unit: "episodes" });

export const submittedAt = (hour: number) => new Date(2026, 9, 20, hour, 15).toISOString();

export const noon = (day: number) => new Date(2026, 9, day, 12).toISOString();

export const draft = (overrides: Partial<ActivityDraft> = {}): ActivityDraft => ({
	...initialActivityDraft(flat, loaded(), TODAY),
	...overrides,
});

export const unplayed = { runtime: null, position: null, progressPercent: null };

export const timedDraft = (finished: string, started = "") =>
	draft({
		when: "date",
		intent: "progress",
		time: { timeZone: ZONE, started: { value: started }, finished: { value: finished } },
	});

export const entry = (
	value: Partial<ActivityDraft>,
	logger: MediaActivityProfile = flat,
	episodeEntityIds: readonly string[] = [],
	extra: Record<string, unknown> = {},
) =>
	activityEntryDraft({
		logger,
		timeZone: ZONE,
		episodeEntityIds,
		draft: draft(value),
		entityId: "entity-1",
		context: loaded(extra),
	});
