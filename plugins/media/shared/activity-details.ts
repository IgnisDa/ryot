import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	type AuthoredPropertySchema,
	jsonValueEquals,
	staticChoices,
} from "@ryot-io/plugin-kit/schema";

import { ConsumedOn } from "./consumed-on";
import { consumptionEventSlugs } from "./consumption-projection";
import { GamePlatform } from "./game-platforms";
import { mediaActivityDetailUses } from "./media-activity-profiles";
import { catalogMessage } from "./messages.generated";
import {
	GameCompletionExtent,
	gameCompletionExtentMessage,
	gameCompletionExtents,
} from "./video-game";

type ConsumptionEventSlug = (typeof consumptionEventSlugs)[number];

const TimeSpent = Schema.Finite.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));

type ActivityDetail = {
	readonly schema: Schema.Top;
	/** Whether an automatic completion copies it from the progress that completed it. */
	readonly inherited: boolean;
	readonly events: readonly ConsumptionEventSlug[];
	/** Events on which every media type shows it without More details. */
	readonly prominentOn?: readonly ConsumptionEventSlug[];
	readonly field: AuthoredPropertySchema["fields"][string];
};

const detail = <const Detail extends ActivityDetail>(value: Detail) => value;

/**
 * The facts a person records about one consumption beyond its date and progress, with the
 * consumption events that declare each; media types choose theirs in their activity profile.
 * Manifest event schemas, operation inputs, edits, automatic completions and analytics facts derive
 * from it.
 */
export const mediaActivityDetails = {
	timeSpent: detail({
		inherited: true,
		schema: TimeSpent,
		prominentOn: ["progress"],
		events: consumptionEventSlugs,
		field: {
			type: "number",
			validation: { minimum: 0 },
			label: catalogMessage("property.time-spent"),
			description:
				"Total minutes spent on this run so far, not only since the previous record; empty is unknown",
		},
	}),
	platform: detail({
		inherited: true,
		schema: GamePlatform,
		events: ["progress", "complete", "dropped", "on_hold"],
		field: {
			type: "string",
			label: catalogMessage("property.platform"),
			validation: { minLength: 1, pattern: "\\S" },
			description:
				"The hardware this playthrough was played on; a different platform is a separate playthrough",
		},
	}),
	completionExtent: detail({
		inherited: false,
		events: ["complete"],
		schema: GameCompletionExtent,
		choices: gameCompletionExtents,
		choiceLabel: gameCompletionExtentMessage,
		field: {
			type: "enum",
			label: catalogMessage("property.completion-extent"),
			description: "How much of the game this completion finished",
			choices: staticChoices(gameCompletionExtents, gameCompletionExtentMessage),
		},
	}),
	consumedOn: detail({
		inherited: true,
		schema: ConsumedOn,
		events: consumptionEventSlugs,
		field: {
			type: "array",
			label: catalogMessage("property.consumed-on"),
			description:
				"The services, apps, stores or formats this content was consumed through (e.g. Netflix, Kindle, Steam)",
			items: {
				type: "string",
				label: catalogMessage("property.source"),
				description: "A service, app, store or format",
			},
		},
	}),
} as const;

export type MediaActivityDetailKey = keyof typeof mediaActivityDetails;

/** Every detail, in the order forms show them. */
export const mediaActivityDetailKeys = [
	"platform",
	"consumedOn",
	"timeSpent",
	"completionExtent",
] as const satisfies readonly MediaActivityDetailKey[];

export const MediaActivityDetails = Schema.Struct({
	platform: Schema.optionalKey(mediaActivityDetails.platform.schema),
	timeSpent: Schema.optionalKey(mediaActivityDetails.timeSpent.schema),
	consumedOn: Schema.optionalKey(mediaActivityDetails.consumedOn.schema),
	completionExtent: Schema.optionalKey(mediaActivityDetails.completionExtent.schema),
});

export type MediaActivityDetails = typeof MediaActivityDetails.Type;

/** An edit of activity details: a value sets the detail and `null` removes it. */
export const MediaActivityDetailsPatch = Schema.Struct({
	platform: Schema.optionalKey(Schema.NullOr(mediaActivityDetails.platform.schema)),
	timeSpent: Schema.optionalKey(Schema.NullOr(mediaActivityDetails.timeSpent.schema)),
	consumedOn: Schema.optionalKey(Schema.NullOr(mediaActivityDetails.consumedOn.schema)),
	completionExtent: Schema.optionalKey(Schema.NullOr(mediaActivityDetails.completionExtent.schema)),
});

export type MediaActivityDetailsPatch = typeof MediaActivityDetailsPatch.Type;

export const mediaActivityDetailsPatch = (
	stored: MediaActivityDetails,
	next: MediaActivityDetails,
): MediaActivityDetailsPatch => {
	const changed = (key: MediaActivityDetailKey) =>
		!jsonValueEquals(next[key] ?? null, stored[key] ?? null);
	return {
		...(changed("consumedOn") ? { consumedOn: next.consumedOn ?? null } : {}),
		...(changed("timeSpent") ? { timeSpent: next.timeSpent ?? null } : {}),
		...(changed("platform") ? { platform: next.platform ?? null } : {}),
		...(changed("completionExtent") ? { completionExtent: next.completionExtent ?? null } : {}),
	};
};

/**
 * The details an event of `eventSchemaSlug` declares on `entitySchemaSlug`; without a media type,
 * those every media type declares.
 */
export const mediaActivityDetailKeysFor = (
	entitySchemaSlug: string | undefined,
	eventSchemaSlug: string,
): readonly MediaActivityDetailKey[] => {
	const uses = mediaActivityDetailUses(entitySchemaSlug);
	return mediaActivityDetailKeys.filter((key) => {
		const { events }: ActivityDetail = mediaActivityDetails[key];
		return uses[key] !== undefined && events.some((event) => event === eventSchemaSlug);
	});
};

/** Whether the sheet shows `key` on an event of `eventSchemaSlug` without More details. */
export const isProminentMediaActivityDetail = (
	entitySchemaSlug: string | undefined,
	eventSchemaSlug: string,
	key: MediaActivityDetailKey,
) => {
	const { prominentOn }: ActivityDetail = mediaActivityDetails[key];
	return (
		mediaActivityDetailUses(entitySchemaSlug)[key]?.prominent === true ||
		prominentOn?.some((event) => event === eventSchemaSlug) === true
	);
};

export const mediaActivityDetailFields = (
	entitySchemaSlug: string | undefined,
	eventSchemaSlug: string,
): AuthoredPropertySchema["fields"] =>
	Object.fromEntries(
		mediaActivityDetailKeysFor(entitySchemaSlug, eventSchemaSlug).map((key) => [
			key,
			mediaActivityDetails[key].field,
		]),
	);

/** Whether `entitySchemaSlug` records playthroughs on platforms, which may run concurrently. */
export const recordsPlatforms = (entitySchemaSlug: string) =>
	mediaActivityDetailKeysFor(entitySchemaSlug, "progress").includes("platform");
