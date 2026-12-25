import type { MediaActivityDetailKey } from "./activity-details";
import type { ConsumptionBasisProperty, ConsumptionUnit, MediaItemUnit } from "./consumption";
import type { builtinMediaEntitySchemaSlugs } from "./media-schema-slugs";

/** What someone does with a title. */
export type ActivityVerb = "read" | "play" | "watch" | "listen";

/**
 * How a media type is logged: titles followed episode by episode, positional titles followed by a
 * cumulative episode, chapter or volume, or flat titles followed by percent, or by pages or minutes.
 */
export type MediaActivityProfile = {
	readonly verb: ActivityVerb;
	readonly details: MediaActivityDetailUses;
} & (
	| { readonly family: "show" | "podcast" }
	| { readonly family: "flat"; readonly progressUnit?: MediaProgressUnit }
	| { readonly family: "positional"; readonly units: readonly [MediaItemUnit, ...MediaItemUnit[]] }
);

type MediaActivityDetailUse = { readonly prominent?: true };

/** The details a media type records; prominent ones show without More details. */
type MediaActivityDetailUses = {
	readonly [Key in MediaActivityDetailKey]?: MediaActivityDetailUse;
};

/** The unit a flat title's progress counts in, and the loaded field that holds its total. */
type MediaProgressUnit =
	| { readonly unit: "pages"; readonly field: "pages" }
	| { readonly unit: "minutes"; readonly field: "runtime" };

/** How far into one episode someone is counts in minutes of its runtime. */
export const episodeProgressUnit = { unit: "minutes", field: "runtime" } as const;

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
const timed = {
	basis: defaultConsumptionBasisRule,
	progressUnit: { unit: "minutes", field: "runtime" },
} as const;
const pages = {
	basis: { unit: "pages", property: "pages" },
	progressUnit: { unit: "pages", field: "pages" },
} as const;
const episodeParent = { totalsUnit: "minutes", basis: { unit: "episodes" } } as const;

export const mediaActivityProfiles = {
	book: { verb: "read", ...pages, family: "flat", details: commonDetails },
	movie: { verb: "watch", ...timed, family: "flat", details: commonDetails },
	audiobook: { verb: "listen", ...timed, family: "flat", details: commonDetails },
	"comic-book": { verb: "read", ...pages, family: "flat", details: commonDetails },
	show: { verb: "watch", ...episodeParent, family: "show", details: commonDetails },
	podcast: { verb: "listen", ...episodeParent, family: "podcast", details: commonDetails },
	video: {
		verb: "watch",
		...timed,
		family: "flat",
		details: commonDetails,
		basis: { divisor: 60, unit: "minutes", property: "duration" },
	},
	"visual-novel": {
		verb: "play",
		...timed,
		family: "flat",
		details: commonDetails,
		basis: { unit: "minutes", property: "lengthMinutes" },
	},
	music: {
		verb: "listen",
		...timed,
		family: "flat",
		details: commonDetails,
		basis: { divisor: 60, unit: "minutes", property: "duration" },
	},
	anime: {
		verb: "watch",
		units: ["episodes"],
		family: "positional",
		details: commonDetails,
		basis: { unit: "episodes", property: "episodes" },
	},
	manga: {
		verb: "read",
		family: "positional",
		details: commonDetails,
		units: ["chapters", "volumes"],
		basis: { unit: "chapters", property: "chapters" },
		volumes: { unit: "volumes", property: "volumes" },
	},
	"video-game": {
		verb: "play",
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

export const mediaActivityVerb = (entitySchemaSlug: string | undefined): ActivityVerb => {
	if (entitySchemaSlug === "podcast-episode") {
		return "listen";
	}
	return (
		(entitySchemaSlug === undefined ? undefined : mediaActivityProfile(entitySchemaSlug))?.verb ??
		"watch"
	);
};

/** The units of a title's individually numbered items, or `undefined` when it has none. */
export const mediaItemUnits = (entitySchemaSlug: string) => {
	const profile = mediaActivityProfile(entitySchemaSlug);
	return profile?.family === "positional" ? profile.units : undefined;
};

export const isPositional = (entitySchemaSlug: string) =>
	mediaItemUnits(entitySchemaSlug) !== undefined;

export const isEpisodicParent = (entitySchemaSlug: string) => {
	const family = mediaActivityProfile(entitySchemaSlug)?.family;
	return family === "show" || family === "podcast";
};

const episodeSchemaSlugs = new Set(["show-episode", "podcast-episode"]);

export const isEpisode = (entitySchemaSlug: string) => episodeSchemaSlugs.has(entitySchemaSlug);

/** The units a cumulative position counts in, or `undefined` when progress is only a percent. */
export const mediaProgressUnits = (
	entitySchemaSlug: string,
): undefined | readonly ConsumptionUnit[] => {
	if (isEpisode(entitySchemaSlug)) {
		return [episodeProgressUnit.unit];
	}
	const profile = mediaActivityProfile(entitySchemaSlug);
	return profile?.family === "flat" && profile.progressUnit !== undefined
		? [profile.progressUnit.unit]
		: mediaItemUnits(entitySchemaSlug);
};

export const consumptionBasisRule = (slug: string, positionUnit?: ConsumptionUnit) => {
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
