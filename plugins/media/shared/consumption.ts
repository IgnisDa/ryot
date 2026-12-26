import { Schema } from "@ryot-io/plugin-kit/effect";

import { consumptionBasisRule, mediaActivityProfiles } from "./media-activity-profiles";
import { catalogMessage } from "./messages.generated";

export const ConsumptionUnit = Schema.Literals([
	"minutes",
	"pages",
	"episodes",
	"chapters",
	"volumes",
]);
export type ConsumptionUnit = typeof ConsumptionUnit.Type;

export const ConsumptionBasisProperty = Schema.Literals([
	"runtime",
	"duration",
	"lengthMinutes",
	"pages",
	"episodes",
	"chapters",
	"volumes",
]);

export type ConsumptionBasisProperty = typeof ConsumptionBasisProperty.Type;

export const ConsumptionBasis = Schema.Struct({
	unit: ConsumptionUnit,
	property: Schema.optionalKey(ConsumptionBasisProperty),
	total: Schema.optionalKey(Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type ConsumptionBasis = typeof ConsumptionBasis.Type;

/** Days a source `calendarDate` may differ from the UTC date of the event's `occurredAt`. */
export const CALENDAR_DATE_TOLERANCE_DAYS = 1;

/** The units of an individually numbered item. Pages and minutes only measure how far a run is. */
export const MediaItemUnit = Schema.Literals(["episodes", "chapters", "volumes"]);
export type MediaItemUnit = typeof MediaItemUnit.Type;

const Nonnegative = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));

export const MediaPosition = Schema.Struct({
	position: Nonnegative,
	unit: ConsumptionUnit,
	volume: Schema.optionalKey(Nonnegative),
});
export type MediaPosition = typeof MediaPosition.Type;

/** How far the current run is: the logged position and its known total, or only a percent. */
export type MediaProgress = {
	readonly positionTotal: null | number;
	readonly position: null | MediaPosition;
	readonly progressPercent: null | number;
};

/** Whether recorded progress is at the end of what its own consumption basis measures. */
export const progressReachesTotal = (properties: Readonly<Record<string, unknown>>) => {
	const { position, progressPercent, consumptionBasis: basis } = properties;
	return (
		progressPercent === 100 ||
		(Schema.is(ConsumptionBasis)(basis) &&
			basis.total !== undefined &&
			basis.total > 0 &&
			Schema.is(MediaPosition)(position) &&
			basis.unit === position.unit &&
			position.position >= basis.total)
	);
};

export const SourceProgress = Schema.Struct({
	...MediaPosition.fields,
	unit: MediaItemUnit,
	percent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0), Schema.isLessThanOrEqualTo(100)),
});

export const hasStrayVolume = (position: Pick<MediaPosition, "unit" | "volume">) =>
	position.volume !== undefined && position.unit !== "chapters";

export const mediaPositionError = (
	units: undefined | readonly ConsumptionUnit[],
	position: MediaPosition,
) => {
	if (!units?.includes(position.unit)) {
		return catalogMessage("rejection.position.unsupported");
	}
	if (position.unit === "episodes" && !Number.isInteger(position.position)) {
		return catalogMessage("rejection.position.episode-not-whole");
	}
	return hasStrayVolume(position)
		? catalogMessage("rejection.position.volume-without-chapter")
		: undefined;
};

export const sameMediaPosition = (
	left: undefined | MediaPosition,
	right: undefined | MediaPosition,
) =>
	left?.unit === right?.unit &&
	left?.position === right?.position &&
	left?.volume === right?.volume;

export const defaultConsumptionBasisRule = consumptionBasisRule("");
export const consumptionBasisRules: ReadonlyMap<string, typeof defaultConsumptionBasisRule> =
	new Map(Object.entries(mediaActivityProfiles).map(([slug, profile]) => [slug, profile.basis]));

export const consumptionBasisFor = (
	slug: string,
	properties: Readonly<Record<string, unknown>>,
	positionUnit?: ConsumptionUnit,
): ConsumptionBasis => {
	const { unit, property, divisor = 1 } = consumptionBasisRule(slug, positionUnit);
	const value = property === undefined ? undefined : properties[property];
	return {
		unit,
		...(property === undefined ? {} : { property }),
		...(typeof value === "number" && Number.isFinite(value) && value >= 0
			? { total: value / divisor }
			: {}),
	};
};
