import type { SelectCodes } from "@ryot-io/plugin-kit/messages";

import type { MediaActivityDetailKey } from "./activity-details";
import type { ConsumptionBasisProperty, ConsumptionUnit, MediaItemUnit } from "./consumption";
import type { builtinMediaEntitySchemaSlugs } from "./media-schema-slugs";
import type { Catalog } from "./messages.generated";

export type ActivityVerb = "read" | "play" | "watch" | "listen";

/** What a title is called in messages that name its type. */
export type MediaTitleKind = SelectCodes<Catalog, "activity.row-completion", "kind">;

/**
 * How a media type is logged: titles followed episode by episode, positional titles followed by a
 * cumulative episode, chapter or volume, or flat titles followed by percent, or by pages or minutes.
 */
export type MediaActivityProfile = {
	readonly verb: ActivityVerb;
	readonly kind: MediaTitleKind;
	readonly details: MediaActivityDetailUses;
} & (
	| { readonly family: "show" | "podcast" }
	| { readonly family: "positional"; readonly units: readonly [MediaItemUnit, ...MediaItemUnit[]] }
	| {
			/** Rarely finished in one sitting, so it is started, then updated or finished. */
			readonly long?: true;
			readonly family: "flat";
			readonly progressUnit?: MediaProgressUnit;
	  }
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
	/** The number that sizes a title up in lists; left out where lists show something else. */
	readonly size?: { readonly property: string; readonly unit: ConsumptionUnit };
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
	show: { kind: "show", verb: "watch", ...episodeParent, family: "show", details: commonDetails },
	book: {
		long: true,
		kind: "book",
		verb: "read",
		...pages,
		family: "flat",
		details: commonDetails,
	},
	movie: {
		kind: "movie",
		verb: "watch",
		size: { unit: "minutes", property: "runtime" },
		...timed,
		family: "flat",
		details: commonDetails,
	},
	video: {
		kind: "video",
		verb: "watch",
		...timed,
		family: "flat",
		details: commonDetails,
		basis: { divisor: 60, unit: "minutes", property: "duration" },
	},
	music: {
		kind: "music",
		verb: "listen",
		...timed,
		family: "flat",
		details: commonDetails,
		basis: { divisor: 60, unit: "minutes", property: "duration" },
	},
	"comic-book": {
		long: true,
		verb: "read",
		kind: "comic_book",
		size: { unit: "pages", property: "pages" },
		...pages,
		family: "flat",
		details: commonDetails,
	},
	audiobook: {
		long: true,
		verb: "listen",
		kind: "audiobook",
		size: { unit: "minutes", property: "runtime" },
		...timed,
		family: "flat",
		details: commonDetails,
	},
	podcast: {
		verb: "listen",
		kind: "podcast",
		size: { unit: "episodes", property: "totalEpisodes" },
		...episodeParent,
		family: "podcast",
		details: commonDetails,
	},
	anime: {
		kind: "anime",
		verb: "watch",
		units: ["episodes"],
		family: "positional",
		details: commonDetails,
		size: { unit: "episodes", property: "episodes" },
		basis: { unit: "episodes", property: "episodes" },
	},
	"visual-novel": {
		long: true,
		verb: "play",
		kind: "visual_novel",
		size: { unit: "minutes", property: "lengthMinutes" },
		...timed,
		family: "flat",
		details: commonDetails,
		basis: { unit: "minutes", property: "lengthMinutes" },
	},
	"video-game": {
		long: true,
		verb: "play",
		family: "flat",
		kind: "video_game",
		basis: { unit: "minutes" },
		details: {
			platform: { prominent: true },
			timeSpent: { prominent: true },
			consumedOn: { prominent: true },
			completionExtent: { prominent: true },
		},
	},
	manga: {
		verb: "read",
		kind: "manga",
		family: "positional",
		details: commonDetails,
		units: ["chapters", "volumes"],
		size: { unit: "chapters", property: "chapters" },
		basis: { unit: "chapters", property: "chapters" },
		volumes: { unit: "volumes", property: "volumes" },
	},
} as const satisfies Record<
	(typeof builtinMediaEntitySchemaSlugs)[number],
	Measurements & MediaActivityProfile
>;

const profilesBySlug = new Map<string, Measurements & MediaActivityProfile>(
	Object.entries(mediaActivityProfiles),
);

export const mediaActivityProfile = (entitySchemaSlug: string) =>
	profilesBySlug.get(entitySchemaSlug);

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
