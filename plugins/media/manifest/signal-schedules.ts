import type { PluginSignalSchedule } from "@ryot-io/plugin-kit/manifest";
import type { Join, Predicate, ScalarExpression, TableReference } from "@ryot-io/plugin-kit/ryotql";
import {
	and,
	castDate,
	castText,
	coalesce,
	column,
	concat,
	dateAdd,
	entitySchemaPredicate,
	eq,
	field,
	gt,
	gte,
	inArray,
	join,
	literal,
	not,
	propertyDate,
	relationshipSchemaPredicate,
	schemaOwnerPredicate,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { SignalSchemaSlug } from "@ryot-io/plugin-kit/schema";

import { libraryLinkExists, libraryLinkSource } from "../shared/entity-selections";
import {
	joinedLibraryLink,
	librarySummary,
	storedLibrarySummaryValue,
} from "../shared/library-summary";
import {
	occursAt,
	podcastEpisodicKindConfig,
	showEpisodicKindConfig,
} from "../shared/lifecycle-expressions";
import {
	followedFlatMediaSchemaSlugs,
	followedMediaSchemaSlugs,
} from "../shared/media-schema-slugs";
import {
	animeAiringSource,
	episodeSource,
	flatReleaseSource,
	self,
	subjectOf,
} from "./calendar-sources";

const RELEASED_SIGNAL = SignalSchemaSlug.make("media.released");
const VIDEO_SIGNAL = SignalSchemaSlug.make("media.video-published");
const STALE_SIGNAL = SignalSchemaSlug.make("media.progress-stale");
const AVAILABLE_SIGNAL = SignalSchemaSlug.make("media.episodes-available");

const PROVIDER_FRESHNESS_HOURS = 72;

const releaseSchedule = (input: {
	readonly slug: string;
	readonly where: Predicate;
	readonly root: TableReference;
	readonly dueAt: ScalarExpression;
	readonly joins?: readonly Join[];
	readonly instantAt?: ScalarExpression;
	readonly occurrence: ScalarExpression;
	readonly precision: "date" | "instant";
	readonly confirmedAt?: ScalarExpression;
	readonly subject: ReturnType<typeof subjectOf>;
	readonly positions?: Readonly<Record<string, ScalarExpression>>;
}) => {
	const positions = Object.entries(input.positions ?? {});
	const monitored = libraryLinkSource(
		input.root,
		`${input.root.alias}Monitoring`,
		"media-monitoring",
	);
	return {
		dueAt: "dueAt",
		...(input.instantAt === undefined ? {} : { instantAt: "instantAt" }),
		slug: input.slug,
		subject: input.subject,
		signal: RELEASED_SIGNAL,
		occurrence: "occurrence",
		precision: input.precision,
		freshness: { confirmedAt: "confirmedAt", maxAgeHours: PROVIDER_FRESHNESS_HOURS },
		properties: {
			entityName: "entityName",
			...Object.fromEntries(positions.map(([property]) => [property, property])),
		},
		query: {
			from: monitored.from,
			where: and(monitored.where, input.where),
			joins: [...monitored.joins, ...(input.joins ?? [])],
			output: {
				type: "rows",
				fields: [
					field("dueAt", input.dueAt),
					...(input.instantAt === undefined ? [] : [field("instantAt", input.instantAt)]),
					field("occurrence", input.occurrence),
					field("entityName", column(input.root, "name")),
					field(
						"confirmedAt",
						coalesce(
							input.confirmedAt ?? literal(null),
							column(input.root, "providerCheckedAt"),
							castDate(literal("1970-01-01T00:00:00.000Z")),
						),
					),
					...positions.map(([property, expression]) => field(property, expression)),
				],
			},
		},
	} satisfies PluginSignalSchedule;
};

const episodeReleases = (
	config: typeof showEpisodicKindConfig | typeof podcastEpisodicKindConfig,
) => {
	const source = episodeSource(config);
	return releaseSchedule({
		precision: "date",
		root: source.parent,
		dueAt: source.time.date,
		joins: source.parentJoins,
		instantAt: source.time.instant,
		...(config.kind === "show"
			? { confirmedAt: propertyDate(source.episode, "airingConfirmedAt") }
			: {}),
		slug: `${config.kind}-episode-releases`,
		occurrence: column(source.episode, "id"),
		subject: subjectOf(config.parentSchemaSlug, [config.parentSchemaSlug]),
		where: source.seasonNumber
			? and(source.query.where, gt(source.seasonNumber, literal(0)))
			: source.query.where,
		positions: {
			episodeNumber: source.episodeNumber,
			...(source.seasonNumber ? { seasonNumber: source.seasonNumber } : {}),
		},
	});
};

const animeReleases = () => {
	const source = animeAiringSource();
	return releaseSchedule({
		root: source.anime,
		where: source.where,
		precision: "instant",
		dueAt: source.airingAt,
		joins: [source.element],
		slug: "anime-airing-releases",
		subject: subjectOf("anime", ["anime"]),
		positions: { episodeNumber: source.episodeNumber },
		occurrence: concat(column(source.anime, "id"), literal(":"), castText(source.episodeNumber)),
	});
};

const flatReleases = () => {
	const source = flatReleaseSource();
	return releaseSchedule({
		precision: "date",
		root: source.entity,
		where: source.where,
		slug: "flat-releases",
		dueAt: occursAt(source.entity),
		occurrence: column(source.entity, "id"),
		subject: subjectOf("entity", followedFlatMediaSchemaSlugs),
	});
};

/**
 * Due when a monitored person's video comes out, unless the user already has it. Videos from before
 * they started monitoring stay quiet.
 */
const videoReleases = () => {
	const video = table("entity", "video");
	const creator = table("entity", "videoCreator");
	const credit = table("relationship", "videoCredit");
	const monitored = libraryLinkSource(creator, "videoCreatorMonitoring", "media-monitoring");
	return {
		dueAt: "dueAt",
		precision: "date",
		signal: VIDEO_SIGNAL,
		slug: "video-releases",
		occurrence: "occurrence",
		subject: subjectOf("video", ["video"]),
		properties: { entityName: "entityName", creatorName: "creatorName" },
		freshness: { confirmedAt: "confirmedAt", maxAgeHours: PROVIDER_FRESHNESS_HOURS },
		query: {
			from: monitored.from,
			joins: [
				...monitored.joins,
				join("inner", credit, eq(column(credit, "sourceEntityId"), column(creator, "id"))),
				join("inner", video, eq(column(credit, "targetEntityId"), column(video, "id"))),
			],
			where: and(
				monitored.where,
				entitySchemaPredicate(creator, "person", self),
				entitySchemaPredicate(video, "video", self),
				relationshipSchemaPredicate(credit, "person-to-video", self),
				gte(occursAt(video), dateAdd(column(monitored.link, "createdAt"), -1, "day")),
				not(libraryLinkExists(video, "videoLibrary", "in-media-library")),
			),
			output: {
				type: "rows",
				fields: [
					field("dueAt", occursAt(video)),
					field("occurrence", column(video, "id")),
					field("entityName", column(video, "name")),
					field("creatorName", column(creator, "name")),
					field(
						"confirmedAt",
						coalesce(
							column(creator, "providerCheckedAt"),
							castDate(literal("1970-01-01T00:00:00.000Z")),
						),
					),
				],
			},
		},
	} satisfies PluginSignalSchedule;
};

const staleProgress = (state: "on_hold" | "in_progress", days: number) => {
	const entity = table("entity", "entity");
	const library = libraryLinkSource(entity, "staleLibrary", "in-media-library");
	const link = joinedLibraryLink(library.link);
	const summary = librarySummary(link);
	return {
		dueAt: "dueAt",
		delayDays: days,
		entitlement: "pro",
		precision: "instant",
		signal: STALE_SIGNAL,
		occurrence: "occurrence",
		slug: `${state.replace("_", "-")}-stale`,
		subject: subjectOf("entity", followedMediaSchemaSlugs),
		properties: { days: "days", entityName: "entityName", lifecycleState: "lifecycleState" },
		query: {
			from: library.from,
			joins: library.joins,
			where: and(
				library.where,
				schemaOwnerPredicate(entity, "entitySchemaPluginId", self),
				inArray(
					column(entity, "entitySchemaSlug"),
					followedMediaSchemaSlugs.map((slug) => literal(slug)),
				),
				eq(summary.lifecycleState, literal(state)),
			),
			output: {
				type: "rows",
				fields: [
					field("dueAt", summary.lastActivityAt),
					field(
						"occurrence",
						concat(
							column(entity, "id"),
							literal(`:${state}:`),
							castText(storedLibrarySummaryValue(link, "lastActivityAt")),
						),
					),
					field("days", literal(days)),
					field("lifecycleState", literal(state)),
					field("entityName", column(entity, "name")),
				],
			},
		},
	} satisfies PluginSignalSchedule;
};

/** Due when the title's stored next release arrives. */
const episodesAvailable = (
	config: typeof showEpisodicKindConfig | typeof podcastEpisodicKindConfig,
) => {
	const parent = table("entity", config.parentSchemaSlug);
	const library = libraryLinkSource(parent, "availableLibrary", "in-media-library");
	const link = joinedLibraryLink(library.link);
	const summary = librarySummary(link);
	const stored = (name: "date" | "instant") => storedLibrarySummaryValue(link, "nextRelease", name);
	return {
		dueAt: "dueAt",
		precision: "date",
		instantAt: "instantAt",
		occurrence: "occurrence",
		signal: AVAILABLE_SIGNAL,
		properties: { entityName: "entityName" },
		slug: `${config.kind}-episodes-available`,
		subject: subjectOf(config.parentSchemaSlug, [config.parentSchemaSlug]),
		query: {
			from: library.from,
			joins: library.joins,
			where: and(
				library.where,
				entitySchemaPredicate(parent, config.parentSchemaSlug, self),
				eq(summary.lifecycleState, literal("caught_up")),
				not(libraryLinkExists(parent, "availableMonitoring", "media-monitoring")),
			),
			output: {
				type: "rows",
				fields: [
					field("dueAt", coalesce(summary.nextRelease.date, summary.nextRelease.instant)),
					field("instantAt", summary.nextRelease.instant),
					field("entityName", column(parent, "name")),
					field(
						"occurrence",
						concat(
							column(parent, "id"),
							literal(":"),
							castText(coalesce(stored("instant"), stored("date"))),
						),
					),
				],
			},
		},
	} satisfies PluginSignalSchedule;
};

export const mediaSignalSchedules = () => [
	episodeReleases(showEpisodicKindConfig),
	episodeReleases(podcastEpisodicKindConfig),
	animeReleases(),
	flatReleases(),
	videoReleases(),
	staleProgress("in_progress", 7),
	staleProgress("on_hold", 14),
	episodesAvailable(showEpisodicKindConfig),
	episodesAvailable(podcastEpisodicKindConfig),
];
