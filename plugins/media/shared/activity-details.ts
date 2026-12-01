import { Schema } from "@ryot-app/plugin-kit/effect";
import {
	type AuthoredAppSchema,
	jsonValueEquals,
	staticChoices,
} from "@ryot-app/plugin-kit/schema";

import { ConsumedOn } from "./consumed-on";
import { consumptionEventSlugs } from "./consumption-projection";
import { GamePlatform } from "./game-platforms";
import { catalogMessage } from "./messages.generated";
import { ACTIVITY_DETAIL_TEXT_LIMIT, CONSUMED_ON_SOURCES_LIMIT } from "./remembered-lists";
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
	readonly entities?: readonly string[];
	readonly events: readonly ConsumptionEventSlug[];
	readonly field: AuthoredAppSchema["fields"][string];
};

const detail = <const Detail extends ActivityDetail>(value: Detail) => value;

/**
 * The facts a person records about one consumption beyond its date and progress, with the
 * consumption events and media types that declare each. Manifest event schemas, operation inputs,
 * edits, automatic completions and analytics facts derive from it.
 */
export const mediaActivityDetails = {
	timeSpent: detail({
		inherited: true,
		schema: TimeSpent,
		events: consumptionEventSlugs,
		field: {
			type: "number",
			validation: { minimum: 0 },
			label: catalogMessage("property.time-spent"),
			description: "Time spent consuming this media in minutes",
		},
	}),
	platform: detail({
		inherited: true,
		schema: GamePlatform,
		entities: ["video-game"],
		events: ["progress", "complete", "dropped", "on_hold"],
		field: {
			type: "string",
			label: catalogMessage("property.platform"),
			validation: { minLength: 1, pattern: "\\S", maxLength: ACTIVITY_DETAIL_TEXT_LIMIT },
			description:
				"The hardware this playthrough was played on; a different platform is a separate playthrough",
		},
	}),
	completionExtent: detail({
		inherited: false,
		events: ["complete"],
		entities: ["video-game"],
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
			validation: { maxItems: CONSUMED_ON_SOURCES_LIMIT },
			description:
				"The services, apps, stores or formats this content was consumed through (e.g. Netflix, Kindle, Steam)",
			items: {
				type: "string",
				label: catalogMessage("property.source"),
				description: "A service, app, store or format",
				validation: { maxLength: ACTIVITY_DETAIL_TEXT_LIMIT },
			},
		},
	}),
} as const;

export type MediaActivityDetailKey = keyof typeof mediaActivityDetails;

export const mediaActivityDetailKeys = [
	"consumedOn",
	"timeSpent",
	"platform",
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
): readonly MediaActivityDetailKey[] =>
	mediaActivityDetailKeys.filter((key) => {
		const { events, entities }: ActivityDetail = mediaActivityDetails[key];
		return (
			events.some((event) => event === eventSchemaSlug) &&
			(entities === undefined ||
				(entitySchemaSlug !== undefined && entities.includes(entitySchemaSlug)))
		);
	});

export const mediaActivityDetailFields = (
	entitySchemaSlug: string | undefined,
	eventSchemaSlug: string,
): AuthoredAppSchema["fields"] =>
	Object.fromEntries(
		mediaActivityDetailKeysFor(entitySchemaSlug, eventSchemaSlug).map((key) => [
			key,
			mediaActivityDetails[key].field,
		]),
	);

/** Whether `entitySchemaSlug` records playthroughs on platforms, which may run concurrently. */
export const recordsPlatforms = (entitySchemaSlug: string) =>
	mediaActivityDetailKeysFor(entitySchemaSlug, "progress").includes("platform");
