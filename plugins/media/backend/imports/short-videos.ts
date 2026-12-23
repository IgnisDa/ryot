import type { ImportedShortVideos, MediaImportShortVideos } from "./schemas";

/** A batch takes no further day once its days hold this many videos to look up. */
export const SHORT_VIDEO_LOOKUPS_PER_BATCH = 200;

/** The videos whose kind the source left open, each once. */
export const shortVideoLookups = (days: readonly ImportedShortVideos[]) => [
	...new Set(days.flatMap(({ unsorted }) => unsorted?.externalIds ?? [])),
];

/** `day` with more of the same app and day added, or nothing when `more` is of another one. */
export const addShortVideos = (
	day: undefined | MediaImportShortVideos,
	more: ImportedShortVideos,
): undefined | MediaImportShortVideos => {
	if (day?.app !== more.app || day.calendarDate !== more.calendarDate) {
		return undefined;
	}
	const unsorted = more.unsorted ?? day.unsorted;
	return {
		...day,
		count: day.count + more.count,
		occurredAt: day.occurredAt > more.occurredAt ? day.occurredAt : more.occurredAt,
		...(unsorted && { unsorted: { ...unsorted, externalIds: shortVideoLookups([day, more]) } }),
	};
};
