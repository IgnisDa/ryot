import { DateTime, Option, Schema } from "@ryot-io/plugin-kit/effect";
import { IsoDateString } from "@ryot-io/plugin-kit/ryotql";

import { type MediaPosition, sameMediaPosition } from "../../../shared/consumption";
import { type ListStateProperties, ListStatePropertiesSchema } from "../../../shared/list-state";
import { anilistListState } from "../../lib/anilist-list";
import { AnilistMediaType } from "../../lib/vendors/anilist";

const nonNegativeInteger = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const positiveInteger = Schema.Int.check(Schema.isGreaterThan(0));

export const AniListCarry = Schema.Struct({
	chunk: positiveInteger,
	mediaType: AnilistMediaType,
	observationAt: IsoDateString,
	sourceIndex: nonNegativeInteger,
	sourceAccountId: Schema.NonEmptyString,
	accountConnectionId: Schema.NonEmptyString,
	nextMediaType: Schema.NullOr(AnilistMediaType),
});

const AniListDate = Schema.Struct({
	day: Schema.NullOr(Schema.Int),
	year: Schema.NullOr(Schema.Int),
	month: Schema.NullOr(Schema.Int),
});

const AniListEntry = Schema.Struct({
	id: positiveInteger,
	status: Schema.String,
	updatedAt: Schema.Int,
	mediaId: positiveInteger,
	repeat: nonNegativeInteger,
	startedAt: Schema.NullOr(AniListDate),
	completedAt: Schema.NullOr(AniListDate),
	progress: Schema.NullOr(nonNegativeInteger),
	progressVolumes: Schema.NullOr(nonNegativeInteger),
});

const partialDate = (value: null | typeof AniListDate.Type) => {
	if (value === null) {
		return undefined;
	}
	const date = {
		...(value.day === null ? {} : { day: value.day }),
		...(value.month === null ? {} : { month: value.month }),
		...(value.year === null ? {} : { year: value.year }),
	};
	return Object.keys(date).length ? date : undefined;
};

const listStatePosition = (
	entry: typeof AniListEntry.Type,
	mediaType: AnilistMediaType,
): undefined | MediaPosition => {
	if (mediaType === "ANIME") {
		return entry.progress === null ? undefined : { unit: "episodes", position: entry.progress };
	}
	if (entry.progress !== null) {
		return {
			unit: "chapters",
			position: entry.progress,
			...(entry.progressVolumes === null ? {} : { volume: entry.progressVolumes }),
		};
	}
	return entry.progressVolumes === null
		? undefined
		: { unit: "volumes", position: entry.progressVolumes };
};

export const parseAniListEntry = (
	value: unknown,
	input: { sourceAccountId: string; mediaType: AnilistMediaType },
) => {
	const decoded = Schema.decodeUnknownOption(AniListEntry)(value);
	if (Option.isNone(decoded)) {
		return Option.none();
	}
	const entry = decoded.value;
	const state = anilistListState(entry.status);
	const updatedAt = DateTime.make(entry.updatedAt * 1_000);
	if (!state || Option.isNone(updatedAt)) {
		return Option.none();
	}
	const completedDate = partialDate(entry.completedAt);
	const startedDate = partialDate(entry.startedAt);
	const position = listStatePosition(entry, input.mediaType);
	const properties = {
		...(position === undefined ? {} : { position }),
		...(completedDate ? { completedDate } : {}),
		source: "anilist",
		repeatCount: entry.repeat,
		sourceEntryId: String(entry.id),
		sourceAccountId: input.sourceAccountId,
		sourceUpdatedAt: DateTime.formatIso(updatedAt.value),
		...(startedDate ? { startedDate } : {}),
		state,
	};
	const decodedProperties = Schema.decodeUnknownOption(ListStatePropertiesSchema)(properties);
	return Option.map(decodedProperties, (listStateProperties) => ({
		entry,
		properties: listStateProperties,
	}));
};

const sameDate = (
	left: ListStateProperties["startedDate"],
	right: ListStateProperties["startedDate"],
) =>
	left === undefined
		? right === undefined
		: right !== undefined &&
			left.day === right.day &&
			left.month === right.month &&
			left.year === right.year;

export const sameAniListState = (left: ListStateProperties, right: ListStateProperties) =>
	left.state === right.state &&
	left.repeatCount === right.repeatCount &&
	sameMediaPosition(left.position, right.position) &&
	sameDate(left.startedDate, right.startedDate) &&
	sameDate(left.completedDate, right.completedDate);
