import { executeRyotqlRecipe, type ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { readAllPages } from "@ryot-io/plugin-kit/ryotql";

import { shortVideoDaysRecipe } from "../../shared/short-video-recipes";
import type { MediaImportShortVideos } from "./schemas";

/** What is missing from the counts already recorded, so each day only grows to what its source lists. */
export const unrecordedShortVideos = Effect.fn(function* (
	days: readonly MediaImportShortVideos[],
	host: Pick<ScriptHost, "executeRyotql">,
) {
	if (!days.length) {
		return days;
	}
	const { items } = yield* readAllPages((after) =>
		executeRyotqlRecipe(
			host.executeRyotql,
			shortVideoDaysRecipe({ kind: "self" }),
			{ dates: [...new Set(days.map(({ calendarDate }) => calendarDate))] },
			{ pages: { days: { after } } },
		),
	);
	const recorded = new Map(items.map(({ app, date, count }) => [`${date} ${app}`, count]));
	return days.flatMap((day) => {
		const count = day.count - (recorded.get(`${day.calendarDate} ${day.app}`) ?? 0);
		return count > 0 ? [{ ...day, count }] : [];
	});
});
