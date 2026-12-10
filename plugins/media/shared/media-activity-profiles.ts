import type { MediaActivityDetailKey } from "./activity-details";
import type { MediaPositionUnit } from "./consumption";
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

export const mediaActivityProfiles = {
	show: { family: "show", details: commonDetails },
	music: { family: "flat", details: commonDetails },
	podcast: { family: "podcast", details: commonDetails },
	"visual-novel": { family: "flat", details: commonDetails },
	anime: { units: ["episodes"], family: "positional", details: commonDetails },
	book: { family: "flat", details: commonDetails, progressUnit: { field: "pages" } },
	movie: { family: "flat", details: commonDetails, progressUnit: { field: "runtime" } },
	manga: { family: "positional", details: commonDetails, units: ["chapters", "volumes"] },
	audiobook: { family: "flat", details: commonDetails, progressUnit: { field: "runtime" } },
	"comic-book": { family: "flat", details: commonDetails, progressUnit: { field: "pages" } },
	"video-game": {
		family: "flat",
		details: {
			platform: { prominent: true },
			timeSpent: { prominent: true },
			consumedOn: { prominent: true },
			completionExtent: { prominent: true },
		},
	},
} as const satisfies Record<(typeof builtinMediaEntitySchemaSlugs)[number], MediaActivityProfile>;

const profilesBySlug = new Map<string, MediaActivityProfile>(Object.entries(mediaActivityProfiles));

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

export const mediaProgressUnit = (entitySchemaSlug: string) => {
	const profile = mediaActivityProfile(entitySchemaSlug);
	return profile?.family === "flat" ? profile.progressUnit : undefined;
};
