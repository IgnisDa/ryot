import { Schema } from "@ryot-app/plugin-kit/effect";

import { catalogMessage } from "./messages.generated";

export const videoGameRelationKinds = [
	"Edition",
	"Port",
	"Remake",
	"Remaster",
	"Expanded Game",
	"Expansion",
	"Standalone Expansion",
	"DLC",
	"Mod",
] as const;

const optionalNumber = Schema.optional(Schema.NullOr(Schema.Finite));

const optionalString = Schema.optional(Schema.NullOr(Schema.String));

export const gameCompletionExtents = ["mainStory", "mainAndExtras", "completionist"] as const;

export const GameCompletionExtent = Schema.Literals(gameCompletionExtents);

export type GameCompletionExtent = typeof GameCompletionExtent.Type;

const TimeToBeatSchema = Schema.Struct({
	mainStory: optionalNumber,
	mainAndExtras: optionalNumber,
	completionist: optionalNumber,
});

const PlatformReleaseSchema = Schema.Struct({
	name: Schema.String,
	releaseDate: optionalString,
	releaseRegion: optionalString,
});

export const TimeToBeatValueSchema = Schema.NullOr(TimeToBeatSchema);

export const PlatformReleaseListSchema = Schema.NullOr(Schema.Array(PlatformReleaseSchema));

export type TimeToBeatValue = Schema.Schema.Type<typeof TimeToBeatValueSchema>;

export type PlatformReleaseList = Schema.Schema.Type<typeof PlatformReleaseListSchema>;

const completionExtentMessages = {
	mainStory: catalogMessage("choice.main-story"),
	completionist: catalogMessage("choice.completionist"),
	mainAndExtras: catalogMessage("choice.main-and-extras"),
} as const satisfies Record<GameCompletionExtent, unknown>;

export const gameCompletionExtentMessage = (extent: GameCompletionExtent) =>
	completionExtentMessages[extent];
