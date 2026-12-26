import type { ManifestText } from "@ryot-io/plugin-kit/manifest";
import type { AuthoredPropertySchema } from "@ryot-io/plugin-kit/schema";
import { reviewPropertyFields } from "@ryot-io/plugin-kit/schema";

import { mediaActivityDetailFields } from "../../shared/activity-details";
import type { MediaItemUnit } from "../../shared/consumption";
import {
	isEpisodicParent,
	mediaItemUnits,
	mediaProgressUnits,
} from "../../shared/media-activity-profiles";
import type { MediaGroupSlug } from "../../shared/media-schema-slugs";
import { catalogMessage, catalogRowText } from "../../shared/messages.generated";
import { mediaSchemaAspects } from "../../shared/schema-aspects";
import { shortVideosEventSchemaSlug } from "../../shared/short-videos";
import { calendarDateField, mediaPositionField, withConsumptionFacts } from "./consumption";
import { completionSentences, progressSentences } from "./history";
import {
	animePropertiesSchema,
	audiobookPropertiesSchema,
	bookPropertiesSchema,
	comicBookPropertiesSchema,
	companyPropertiesSchema,
	mangaPropertiesSchema,
	mediaGroupPropertiesSchema,
	moviePropertiesSchema,
	musicPropertiesSchema,
	personPropertiesSchema,
	podcastEpisodePropertiesSchema,
	podcastPropertiesSchema,
	showEpisodePropertiesSchema,
	showPropertiesSchema,
	showSeasonPropertiesSchema,
	videoGamePropertiesSchema,
	videoPropertiesSchema,
	visualNovelPropertiesSchema,
} from "./property";

const startedOnField = {
	type: "datetime" as const,
	label: catalogMessage("property.started-on"),
	description: "Date and time you started consuming this media",
};

const integrationSourceKey = {
	type: "string" as const,
	label: catalogMessage("property.source"),
	description: "Connection that recorded the activity",
};

const withStartedOn = (schema: AuthoredPropertySchema): AuthoredPropertySchema => ({
	...schema,
	fields: { startedOn: startedOnField, ...schema.fields },
});

const withActivityDetails = (
	entitySchemaSlug: string | undefined,
	eventSchemaSlug: string,
	schema: AuthoredPropertySchema,
): AuthoredPropertySchema => ({
	...schema,
	fields: { ...schema.fields, ...mediaActivityDetailFields(entitySchemaSlug, eventSchemaSlug) },
});

const progressPercentPropertiesSchema = (): AuthoredPropertySchema => ({
	fields: {
		progressPercent: {
			type: "number" as const,
			validation: { maximum: 100, exclusiveMinimum: 0 },
			label: catalogMessage("property.progress-percent"),
			description: "Percentage of the media completed so far (0 to 100)",
		},
	},
});

const itemUnitsOf = (entitySchemaSlug: string | undefined) =>
	entitySchemaSlug === undefined ? undefined : mediaItemUnits(entitySchemaSlug);

const progressPropertiesSchemaByEntity = (
	entitySchemaSlug: string | undefined,
): AuthoredPropertySchema => {
	const units = entitySchemaSlug === undefined ? undefined : mediaProgressUnits(entitySchemaSlug);
	return {
		fields: {
			...progressPercentPropertiesSchema().fields,
			...(units === undefined
				? {}
				: {
						position: mediaPositionField(units, {
							label: catalogMessage("property.position"),
							description: "Cumulative position consumed through",
						}),
					}),
		},
	};
};

const statusPropertiesSchemaByEntity = (
	entitySchemaSlug: string | undefined,
): AuthoredPropertySchema =>
	entitySchemaSlug !== undefined && isEpisodicParent(entitySchemaSlug)
		? { fields: {} }
		: progressPropertiesSchemaByEntity(entitySchemaSlug);

const listStateDateComponent = (label: ManifestText, description: string, maximum?: number) => ({
	label,
	description,
	type: "integer" as const,
	validation: { minimum: 1, ...(maximum === undefined ? {} : { maximum }) },
});

const listStateDateField = (label: ManifestText, description: string, position: number) => ({
	label,
	position,
	description,
	type: "object" as const,
	unknownKeys: "strict" as const,
	properties: {
		year: listStateDateComponent(catalogMessage("property.year"), "Year in the AniList date"),
		day: listStateDateComponent(catalogMessage("property.day"), "Day in the AniList date", 31),
		month: listStateDateComponent(
			catalogMessage("property.month"),
			"Month in the AniList date",
			12,
		),
	},
});

const listStateEventSchema = (units: readonly MediaItemUnit[]) => ({
	slug: "list-state",
	name: catalogMessage("event-schema.list-state.name"),
	propertiesSchema: {
		unknownKeys: "strict" as const,
		fields: {
			startedDate: listStateDateField(
				catalogMessage("property.started-date"),
				"The partial start date AniList reports, without inferred components",
				6,
			),
			completedDate: listStateDateField(
				catalogMessage("property.completed-date"),
				"The partial completion date AniList reports, without inferred components",
				7,
			),
			position: {
				...mediaPositionField(units, {
					label: catalogMessage("property.position"),
					description: "The position AniList reports",
				}),
				position: 8,
			},
			repeatCount: {
				position: 5,
				type: "integer" as const,
				label: catalogMessage("property.repeat-count"),
				validation: { minimum: 0, required: true as const },
				description: "The number of repeats recorded by AniList",
			},
			sourceEntryId: {
				position: 2,
				type: "string" as const,
				label: catalogMessage("property.source-entry-id"),
				validation: { minLength: 1, required: true as const },
				description: "The AniList list entry that provided this state",
			},
			sourceUpdatedAt: {
				position: 4,
				type: "datetime" as const,
				validation: { required: true as const },
				label: catalogMessage("property.source-updated-at"),
				description: "The last update time AniList reports for this list entry",
			},
			sourceAccountId: {
				position: 1,
				type: "string" as const,
				label: catalogMessage("property.source-account-id"),
				validation: { minLength: 1, required: true as const },
				description: "The AniList account that provided this list state",
			},
			source: {
				position: 0,
				type: "enum" as const,
				validation: { required: true as const },
				label: catalogMessage("property.source"),
				description: "The source that provided this list state",
				choices: {
					kind: "static" as const,
					values: [{ value: "anilist", label: catalogMessage("choice.anilist") }],
				},
			},
			state: {
				position: 3,
				type: "enum" as const,
				validation: { required: true as const },
				label: catalogMessage("property.list-state"),
				description: "The current state recorded by AniList",
				choices: {
					kind: "static" as const,
					values: [
						{ value: "backlog" },
						{ value: "in_progress" },
						{ value: "on_hold" },
						{ value: "dropped" },
						{ value: "complete" },
					],
				},
			},
		},
	},
});

const lifecycleEventSchemaBySlug = (slug: string, entitySchemaSlug?: string) => {
	const eventSchema = mediaLifecycleEventSchemas(entitySchemaSlug).find(
		(schema) => schema.slug === slug,
	);
	if (!eventSchema) {
		throw new Error(`Missing builtin lifecycle event schema: ${slug}`);
	}
	return eventSchema;
};

const libraryEventSchema = () => ({
	slug: "add-to-media-library",
	propertiesSchema: { fields: {} },
	name: catalogMessage("event-schema.add-to-media-library.name"),
});

const reviewPropertiesSchemaByEntity = (
	entitySchemaSlug: string | undefined,
): AuthoredPropertySchema => {
	const fields: AuthoredPropertySchema["fields"] = {
		...reviewPropertyFields("Your written thoughts or notes about this media"),
		consumptionEventId: {
			type: "string",
			reference: { kind: "event-id" },
			label: catalogMessage("property.about"),
			description: "The completion, progress or status record this review is about",
		},
	};
	const units = itemUnitsOf(entitySchemaSlug);
	return units === undefined
		? { fields }
		: {
				fields: {
					...fields,
					position: mediaPositionField(units, {
						label: catalogMessage("property.reviewed-item"),
						description: "The episode, chapter or volume being reviewed",
					}),
				},
			};
};

const episodeTotalNames: Readonly<Record<string, ManifestText>> = {
	"show-episode": catalogMessage("event-schema.total.show-episodes"),
	"podcast-episode": catalogMessage("event-schema.total.podcast-episodes"),
};

const mediaLifecycleEventSchemas = (entitySchemaSlug?: string) => {
	const units = itemUnitsOf(entitySchemaSlug);
	const totalName =
		entitySchemaSlug === undefined ? undefined : episodeTotalNames[entitySchemaSlug];
	const totals = totalName === undefined ? {} : { totalName };
	return [
		libraryEventSchema(),
		{
			slug: "backlog",
			propertiesSchema: { fields: {} },
			name: catalogMessage("event-schema.backlog.name"),
		},
		{
			slug: "progress",
			name: catalogMessage("event-schema.progress.name"),
			propertiesSchema: withConsumptionFacts(
				withStartedOn(
					withActivityDetails(entitySchemaSlug, "progress", {
						fields: {
							...progressPropertiesSchemaByEntity(entitySchemaSlug).fields,
							integrationSourceKey,
						},
					}),
				),
			),
			history: {
				...totals,
				importedBy: "sourceRun",
				unknownDate: "dateUnknown",
				calendarDate: "calendarDate",
				sentences: progressSentences(
					entitySchemaSlug,
					entitySchemaSlug === undefined ? undefined : mediaProgressUnits(entitySchemaSlug),
				),
			},
		},
		{
			slug: "review",
			name: catalogMessage("event-schema.review.name"),
			propertiesSchema: reviewPropertiesSchemaByEntity(entitySchemaSlug),
		},
		{
			slug: "dropped",
			name: catalogMessage("event-schema.dropped.name"),
			propertiesSchema: withStartedOn(
				withActivityDetails(
					entitySchemaSlug,
					"dropped",
					withConsumptionFacts(statusPropertiesSchemaByEntity(entitySchemaSlug)),
				),
			),
		},
		{
			slug: "on_hold",
			name: catalogMessage("event-schema.on-hold.name"),
			propertiesSchema: withStartedOn(
				withActivityDetails(
					entitySchemaSlug,
					"on_hold",
					withConsumptionFacts(statusPropertiesSchemaByEntity(entitySchemaSlug)),
				),
			),
		},
		{
			slug: "complete",
			name: catalogMessage("event-schema.complete.name"),
			history: {
				...totals,
				importedBy: "sourceRun",
				unknownDate: "dateUnknown",
				role: "completion" as const,
				calendarDate: "calendarDate",
				calculatedBy: "completionKey",
				sentences: completionSentences(entitySchemaSlug),
				...(entitySchemaSlug === "music"
					? { together: catalogRowText("event-schema.complete.together-songs", { count: "count" }) }
					: {}),
			},
			propertiesSchema: withConsumptionFacts(
				withActivityDetails(entitySchemaSlug, "complete", {
					fields: {
						integrationSourceKey,
						startedOn: startedOnField,
						completionKey: {
							type: "string" as const,
							label: catalogMessage("property.automatic-completion-identity"),
							description: "Key of the completion occurrence that derived this record",
						},
						completionSilent: {
							type: "boolean" as const,
							label: catalogMessage("property.silent-history-correction"),
							description: "Whether creating this derived record must skip external delivery",
						},
						dateUnknown: {
							type: "boolean" as const,
							label: catalogMessage("property.date-unknown"),
							description:
								"Whether the completion date is unknown; occurredAt is the real completion time otherwise",
						},
					},
				}),
			),
		},
		...(units !== undefined
			? [
					listStateEventSchema(units),
					{
						slug: "item-complete",
						name: catalogMessage("event-schema.item-complete.name"),
						propertiesSchema: withConsumptionFacts(
							withActivityDetails(entitySchemaSlug, "item-complete", {
								fields: {
									startedOn: startedOnField,
									position: mediaPositionField(units, {
										required: true,
										label: catalogMessage("property.consumed-item"),
										description:
											"One independent numbered occurrence, not cumulative progress or title completion",
									}),
								},
							}),
						),
					},
				]
			: []),
	];
};

/** Sexually explicit titles reach app-store clients as their label, keeping activity facts only. */
const restriction = (label: ManifestText, retainedProperties: readonly string[]) => ({
	label,
	retainedProperties,
	property: "sexualContent",
	hiddenEventProperties: ["text", "isSpoiler"],
});

const buildMediaGroupEntitySchema = (slug: MediaGroupSlug, name: ManifestText, icon: string) => ({
	slug,
	name,
	icon,
	artworkShape: mediaSchemaAspects[slug],
	propertiesSchema: mediaGroupPropertiesSchema,
	eventSchemas: mediaLifecycleEventSchemas(slug).filter(
		(s) => s.slug === "review" || s.slug === "add-to-media-library",
	),
});

/** How many short videos one app showed on one day; the records of a day and app add up. */
const shortVideosEventSchema = {
	slug: shortVideosEventSchemaSlug,
	name: catalogMessage("event-schema.short-videos.name"),
	propertiesSchema: {
		unknownKeys: "strict" as const,
		fields: {
			calendarDate: {
				...calendarDateField,
				position: 2,
				validation: { required: true as const },
				description: "Day the videos were watched on",
			},
			app: {
				position: 0,
				type: "string" as const,
				label: catalogMessage("property.app"),
				description: "App the videos were watched in",
				validation: { maxLength: 100, required: true as const },
			},
			count: {
				position: 1,
				type: "integer" as const,
				description: "Videos this record adds to the day",
				label: catalogMessage("property.short-video-count"),
				validation: { minimum: 1, required: true as const },
			},
		},
	},
};

export const mediaEntitySchemas = () => [
	{
		icon: "library",
		slug: "media-library",
		propertiesSchema: { fields: {} },
		eventSchemas: [shortVideosEventSchema],
		name: catalogMessage("entity-schema.media-library.name"),
		userState: { deniedOperations: ["clear", "merge"] as const },
	},
	{
		icon: "user",
		slug: "person",
		refreshIntervalDays: 365,
		artworkShape: mediaSchemaAspects.person,
		propertiesSchema: personPropertiesSchema,
		name: catalogMessage("entity-schema.person.name"),
		restriction: restriction(catalogMessage("restricted.person"), []),
		eventSchemas: mediaLifecycleEventSchemas("person").filter(
			(schema) => schema.slug === "review" || schema.slug === "add-to-media-library",
		),
	},
	{
		icon: "tags",
		slug: "genre",
		eventSchemas: [],
		propertiesSchema: { fields: {} },
		name: catalogMessage("entity-schema.genre.name"),
	},
	{
		slug: "company",
		icon: "building-2",
		refreshIntervalDays: 365,
		artworkShape: mediaSchemaAspects.company,
		propertiesSchema: companyPropertiesSchema,
		name: catalogMessage("entity-schema.company.name"),
		eventSchemas: mediaLifecycleEventSchemas("company").filter(
			(schema) => schema.slug === "review" || schema.slug === "add-to-media-library",
		),
	},
	buildMediaGroupEntitySchema(
		"movie-group",
		catalogMessage("entity-schema.movie-group.name"),
		"film",
	),
	buildMediaGroupEntitySchema(
		"audiobook-group",
		catalogMessage("entity-schema.audiobook-group.name"),
		"mic",
	),
	buildMediaGroupEntitySchema(
		"book-group",
		catalogMessage("entity-schema.book-group.name"),
		"book-copy",
	),
	buildMediaGroupEntitySchema(
		"comic-book-group",
		catalogMessage("entity-schema.comic-book-group.name"),
		"sparkles",
	),
	buildMediaGroupEntitySchema(
		"music-group",
		catalogMessage("entity-schema.music-group.name"),
		"disc-3",
	),
	buildMediaGroupEntitySchema(
		"video-game-group",
		catalogMessage("entity-schema.video-game-group.name"),
		"joystick",
	),
	{
		slug: "book",
		icon: "book-open",
		refreshIntervalDays: 365,
		occursAtProperties: ["publishDate"],
		artworkShape: mediaSchemaAspects.book,
		propertiesSchema: bookPropertiesSchema,
		name: catalogMessage("entity-schema.book.name"),
		eventSchemas: mediaLifecycleEventSchemas("book"),
		restriction: restriction(catalogMessage("restricted.book"), [
			"pages",
			"publishDate",
			"publishYear",
		]),
	},
	{
		icon: "book-image",
		slug: "comic-book",
		refreshIntervalDays: 365,
		occursAtProperties: ["publishDate"],
		propertiesSchema: comicBookPropertiesSchema,
		artworkShape: mediaSchemaAspects["comic-book"],
		name: catalogMessage("entity-schema.comic-book.name"),
		eventSchemas: mediaLifecycleEventSchemas("comic-book"),
		restriction: restriction(catalogMessage("restricted.comic-book"), [
			"publishDate",
			"publishYear",
		]),
	},
	{
		icon: "tv",
		slug: "anime",
		refreshIntervalDays: 30,
		occursAtProperties: ["publishDate"],
		artworkShape: mediaSchemaAspects.anime,
		propertiesSchema: animePropertiesSchema,
		name: catalogMessage("entity-schema.anime.name"),
		eventSchemas: mediaLifecycleEventSchemas("anime"),
		restriction: restriction(catalogMessage("restricted.anime"), [
			"episodes",
			"airingSchedule",
			"publishDate",
			"publishYear",
		]),
	},
	{
		slug: "movie",
		icon: "clapperboard",
		refreshIntervalDays: 180,
		occursAtProperties: ["publishDate"],
		artworkShape: mediaSchemaAspects.movie,
		propertiesSchema: moviePropertiesSchema,
		name: catalogMessage("entity-schema.movie.name"),
		eventSchemas: mediaLifecycleEventSchemas("movie"),
		restriction: restriction(catalogMessage("restricted.movie"), [
			"runtime",
			"publishDate",
			"publishYear",
		]),
	},
	{
		slug: "show",
		icon: "monitor-play",
		refreshIntervalDays: 7,
		artworkShape: mediaSchemaAspects.show,
		propertiesSchema: showPropertiesSchema,
		name: catalogMessage("entity-schema.show.name"),
		eventSchemas: mediaLifecycleEventSchemas("show").filter((schema) => schema.slug !== "progress"),
		restriction: restriction(catalogMessage("restricted.show"), [
			"totalSeasons",
			"totalEpisodes",
			"publishDate",
			"publishYear",
		]),
	},
	{
		icon: "list-video",
		slug: "show-season",
		propertiesSchema: showSeasonPropertiesSchema,
		name: catalogMessage("entity-schema.show-season.name"),
		restriction: restriction(catalogMessage("restricted.show-season"), [
			"seasonNumber",
			"releaseDate",
		]),
		eventSchemas: [
			lifecycleEventSchemaBySlug("review"),
			lifecycleEventSchemaBySlug("add-to-media-library"),
		],
	},
	{
		icon: "play-square",
		slug: "show-episode",
		propertiesSchema: showEpisodePropertiesSchema,
		occursAtProperties: ["airingAt", "publishDate"],
		name: catalogMessage("entity-schema.show-episode.name"),
		restriction: restriction(catalogMessage("restricted.show-episode"), [
			"seasonNumber",
			"episodeNumber",
			"runtime",
			"airingAt",
			"publishDate",
		]),
		eventSchemas: [
			lifecycleEventSchemaBySlug("progress", "show-episode"),
			lifecycleEventSchemaBySlug("review"),
			lifecycleEventSchemaBySlug("complete", "show-episode"),
			lifecycleEventSchemaBySlug("add-to-media-library"),
		],
	},
	{
		icon: "book",
		slug: "manga",
		refreshIntervalDays: 30,
		occursAtProperties: ["publishDate"],
		artworkShape: mediaSchemaAspects.manga,
		propertiesSchema: mangaPropertiesSchema,
		name: catalogMessage("entity-schema.manga.name"),
		eventSchemas: mediaLifecycleEventSchemas("manga"),
		restriction: restriction(catalogMessage("restricted.manga"), [
			"volumes",
			"chapters",
			"publishDate",
			"publishYear",
		]),
	},
	{
		slug: "audiobook",
		icon: "headphones",
		refreshIntervalDays: 365,
		occursAtProperties: ["publishDate"],
		artworkShape: mediaSchemaAspects.audiobook,
		propertiesSchema: audiobookPropertiesSchema,
		name: catalogMessage("entity-schema.audiobook.name"),
		eventSchemas: mediaLifecycleEventSchemas("audiobook"),
		restriction: restriction(catalogMessage("restricted.audiobook"), [
			"runtime",
			"publishDate",
			"publishYear",
		]),
	},
	{
		slug: "podcast",
		icon: "podcast",
		refreshIntervalDays: 30,
		artworkShape: mediaSchemaAspects.podcast,
		propertiesSchema: podcastPropertiesSchema,
		name: catalogMessage("entity-schema.podcast.name"),
		eventSchemas: mediaLifecycleEventSchemas("podcast").filter(
			(schema) => schema.slug !== "progress",
		),
		restriction: restriction(catalogMessage("restricted.podcast"), [
			"totalEpisodes",
			"publishDate",
			"publishYear",
		]),
	},
	{
		icon: "radio",
		slug: "podcast-episode",
		occursAtProperties: ["airingAt", "publishDate"],
		propertiesSchema: podcastEpisodePropertiesSchema,
		name: catalogMessage("entity-schema.podcast-episode.name"),
		eventSchemas: [
			lifecycleEventSchemaBySlug("progress", "podcast-episode"),
			lifecycleEventSchemaBySlug("review"),
			lifecycleEventSchemaBySlug("complete", "podcast-episode"),
			lifecycleEventSchemaBySlug("add-to-media-library"),
		],
	},
	{
		icon: "gamepad-2",
		slug: "video-game",
		refreshIntervalDays: 180,
		occursAtProperties: ["publishDate"],
		propertiesSchema: videoGamePropertiesSchema,
		artworkShape: mediaSchemaAspects["video-game"],
		name: catalogMessage("entity-schema.video-game.name"),
		eventSchemas: mediaLifecycleEventSchemas("video-game"),
		restriction: restriction(catalogMessage("restricted.video-game"), [
			"publishDate",
			"publishYear",
		]),
	},
	{
		slug: "music",
		icon: "music",
		refreshIntervalDays: 180,
		occursAtProperties: ["publishDate"],
		artworkShape: mediaSchemaAspects.music,
		propertiesSchema: musicPropertiesSchema,
		name: catalogMessage("entity-schema.music.name"),
		eventSchemas: mediaLifecycleEventSchemas("music"),
		restriction: restriction(catalogMessage("restricted.music"), [
			"duration",
			"publishDate",
			"publishYear",
		]),
	},
	{
		slug: "video",
		icon: "video",
		refreshIntervalDays: 365,
		occursAtProperties: ["publishDate"],
		artworkShape: mediaSchemaAspects.video,
		propertiesSchema: videoPropertiesSchema,
		name: catalogMessage("entity-schema.video.name"),
		eventSchemas: mediaLifecycleEventSchemas("video"),
		restriction: restriction(catalogMessage("restricted.video"), [
			"duration",
			"publishDate",
			"publishYear",
		]),
	},
	{
		icon: "book-heart",
		slug: "visual-novel",
		refreshIntervalDays: 180,
		occursAtProperties: ["publishDate"],
		propertiesSchema: visualNovelPropertiesSchema,
		artworkShape: mediaSchemaAspects["visual-novel"],
		name: catalogMessage("entity-schema.visual-novel.name"),
		eventSchemas: mediaLifecycleEventSchemas("visual-novel"),
		restriction: restriction(catalogMessage("restricted.visual-novel"), [
			"lengthMinutes",
			"publishDate",
			"publishYear",
		]),
	},
];
