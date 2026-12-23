import type { MediaActivityDetailKey } from "./activity-details";
import type { ConsumptionBasisProperty, ConsumptionUnit, MediaPositionUnit } from "./consumption";
import type { builtinMediaEntitySchemaSlugs } from "./media-schema-slugs";

/**
 * How a media type is logged: titles followed episode by episode, positional titles followed by a
 * cumulative episode, chapter or volume, or flat titles followed by percent, pages or runtime.
 */
export type MediaActivityProfile = { readonly details: MediaActivityDetailUses } & (
	| { readonly family: "show" | "podcast" }
	| { readonly family: "flat"; readonly progressUnit?: { readonly field: "pages" | "runtime" } }
	| {
			readonly family: "positional";
			readonly units: readonly [MediaPositionUnit, ...MediaPositionUnit[]];
	  }
);

type MediaActivityDetailUse = { readonly prominent?: true };

/** The details a media type records; prominent ones show without More details. */
type MediaActivityDetailUses = {
	readonly [Key in MediaActivityDetailKey]?: MediaActivityDetailUse;
};

const commonDetails = {
	timeSpent: {},
	consumedOn: { prominent: true },
} as const satisfies MediaActivityDetailUses;

type ConsumptionBasisRule = {
	readonly divisor?: number;
	readonly unit: ConsumptionUnit;
	readonly property?: ConsumptionBasisProperty;
};

type Measurements = {
	readonly basis: ConsumptionBasisRule;
	readonly totalsUnit?: ConsumptionUnit;
	readonly volumes?: ConsumptionBasisRule;
};

const defaultConsumptionBasisRule: ConsumptionBasisRule = { unit: "minutes", property: "runtime" };
const runtime = { basis: defaultConsumptionBasisRule };
const pages = {
	progressUnit: { field: "pages" },
	basis: { unit: "pages", property: "pages" },
} as const;
const episodeParent = { totalsUnit: "minutes", basis: { unit: "episodes" } } as const;

export const mediaActivityProfiles = {
	book: { ...pages, family: "flat", details: commonDetails },
	show: { ...episodeParent, family: "show", details: commonDetails },
	"comic-book": { ...pages, family: "flat", details: commonDetails },
	podcast: { ...episodeParent, family: "podcast", details: commonDetails },
	movie: { ...runtime, family: "flat", details: commonDetails, progressUnit: { field: "runtime" } },
	audiobook: {
		...runtime,
		family: "flat",
		details: commonDetails,
		progressUnit: { field: "runtime" },
	},
	music: {
		family: "flat",
		details: commonDetails,
		basis: { divisor: 60, unit: "minutes", property: "duration" },
	},
	video: {
		family: "flat",
		details: commonDetails,
		basis: { divisor: 60, unit: "minutes", property: "duration" },
	},
	"visual-novel": {
		family: "flat",
		details: commonDetails,
		basis: { unit: "minutes", property: "lengthMinutes" },
	},
	anime: {
		units: ["episodes"],
		family: "positional",
		details: commonDetails,
		basis: { unit: "episodes", property: "episodes" },
	},
	manga: {
		family: "positional",
		details: commonDetails,
		units: ["chapters", "volumes"],
		basis: { unit: "chapters", property: "chapters" },
		volumes: { unit: "volumes", property: "volumes" },
	},
	"video-game": {
		family: "flat",
		basis: { unit: "minutes" },
		details: {
			platform: { prominent: true },
			timeSpent: { prominent: true },
			consumedOn: { prominent: true },
			completionExtent: { prominent: true },
		},
	},
} as const satisfies Record<
	(typeof builtinMediaEntitySchemaSlugs)[number],
	Measurements & MediaActivityProfile
>;

const profilesBySlug = new Map<string, Measurements & MediaActivityProfile>(
	Object.entries(mediaActivityProfiles),
);

const mediaActivityProfile = (entitySchemaSlug: string) => profilesBySlug.get(entitySchemaSlug);

/** The details of `entitySchemaSlug`; episodes and unknown media types record the common ones. */
export const mediaActivityDetailUses = (
	entitySchemaSlug: string | undefined,
): MediaActivityDetailUses =>
	(entitySchemaSlug === undefined ? undefined : mediaActivityProfile(entitySchemaSlug))?.details ??
	commonDetails;

export const mediaPositionUnits = (entitySchemaSlug: string) => {
	const profile = mediaActivityProfile(entitySchemaSlug);
	return profile?.family === "positional" ? profile.units : undefined;
};

export const isPositional = (entitySchemaSlug: string) =>
	mediaPositionUnits(entitySchemaSlug) !== undefined;

export const isEpisodicParent = (entitySchemaSlug: string) => {
	const family = mediaActivityProfile(entitySchemaSlug)?.family;
	return family === "show" || family === "podcast";
};

export const mediaSupportsPageProgress = (entitySchemaSlug: string) => {
	const profile = mediaActivityProfile(entitySchemaSlug);
	return profile?.family === "flat" && profile.progressUnit?.field === "pages";
};

export const consumptionBasisRule = (slug: string, positionUnit?: MediaPositionUnit) => {
	const profile = mediaActivityProfile(slug);
	return (
		(positionUnit === "volumes" ? profile?.volumes : undefined) ??
		profile?.basis ??
		defaultConsumptionBasisRule
	);
};

export const mediaTotalsUnit = (slug: string) => {
	const profile = mediaActivityProfile(slug);
	return profile?.totalsUnit ?? profile?.basis.unit ?? defaultConsumptionBasisRule.unit;
};
