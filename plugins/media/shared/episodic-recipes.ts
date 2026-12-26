import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	castBoolean,
	castText,
	coalesce,
	column,
	conditional,
	count,
	type dateBucket,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	eventOrderDescending,
	exists,
	groupAscending,
	groupDescending,
	gt,
	inArray,
	isNull,
	IsoDateString,
	join,
	jsonElementsJoin,
	literal,
	localDate,
	or,
	parameters,
	propertyBoolean,
	propertyJson,
	propertyNumber,
	propertyText,
	relationshipSchemaPredicate,
	reportingTimeZone,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedInclude,
	selectedMeasure,
	selectedOptionalRow,
	type SelectedQuery,
	type SelectedRow,
	selectedRows,
	selectedRowsSource,
	type SelectedSelection,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";
import { EntityId, EventId } from "@ryot-io/plugin-kit/schema";

import { ConsumedOnSelection } from "./consumed-on";
import {
	consumptionAmount,
	consumptionNumber,
	consumptionReady,
	consumptionRows,
	consumptionTotalsSelection,
	consumptionValue,
} from "./consumption-recipes";
import {
	mediaPresentationImageSelection,
	syncedMediaPresentationSelection,
} from "./entity-presentations";
import {
	entityAssetSelection,
	entityId,
	syncedEntityIdentitySelection,
	type Table,
} from "./entity-selections";
import {
	historyEvent,
	historyProjection,
	historySubject,
	mediaEventHistoryRecipe,
} from "./history-recipes";
import { librarySummary, ownLibraryLink } from "./library-summary";
import {
	currentCycleEpisodeProgressSelection,
	entitySchemaIs,
	episodeDisplayStateExpression,
	episodeHasAired,
	episodeIsUpcoming,
	EpisodeLifecycleStateSchema,
	episodeReleaseTime,
	type EpisodicEpisodeCounts,
	episodicEpisodeCounts,
	episodicEpisodeQuery,
	type EpisodicKindConfig,
	episodicLifecycleExpressions,
	EpisodicLifecycleStateSchema,
	episodicNextUpInclude,
	relationshipConnects,
	sameSchemaOwner,
	type ScalarExpression,
	showEpisodicKindConfig,
} from "./lifecycle-expressions";
import { mediaTotalsUnit } from "./media-activity-profiles";
import { mediaHasCopies } from "./media-copy-recipes";
import {
	compareMediaActivityDescending,
	creditCharacterSelection,
	eventSchemaIsOneOf,
	mediaActivityEventSelection,
	mediaActivityParentSlugs,
	mediaCollectionActivityEvent,
	mediaCollectionEventsQuery,
	mediaCollectionHistory,
	mediaCompanyRecipe,
	mediaEntityEventsQuery,
	mediaEventSnapshotSelection,
	type MediaExtraQueries,
	mediaGenresInclude,
	mediaIsCustom,
	mediaOverviewQueries,
	mediaParentHistory,
	mediaPeopleRecipe,
	mediaReviewEventSelection,
	mediaSummaryQueries,
	mediaSummaryResult,
	mediaSummarySelection,
} from "./media-recipes";
import { catalogMessage } from "./messages.generated";
import {
	mediaDetailLimits,
	mediaEntityParameters,
	mediaEpisodeParameters,
} from "./query-parameters";

const episodicEpisodeSlugs = ["review"] as const;
const episodicHistorySlugs = ["review", "progress", "complete"] as const;

/** Joins and predicate selecting the episodes a container holds through one relationship. */
const episodeTraversal = (input: {
	readonly alias: string;
	readonly episode: Table;
	readonly container: Table;
	readonly relationshipSlug: string;
	readonly episodeSchemaSlug: string;
}) => {
	const relationship = table("relationship", `${input.alias}Relationship`);
	return {
		joins: [
			join(
				"inner",
				relationship,
				eq(column(relationship, "targetEntityId"), column(input.episode, "id")),
			),
		],
		where: and(
			entitySchemaIs(input.episode, input.episodeSchemaSlug),
			relationshipConnects(relationship, input.container, input.episode, input.relationshipSlug),
		),
	};
};

export const episodicEpisodeSelection = (
	episode: Table,
	parent: Table,
	alias: string,
	kind: EpisodicKindConfig["kind"],
) => ({
	...syncedMediaPresentationSelection(episode, kind === "show" ? "still" : "cover"),
	...entityAssetSelection(episode),
	...currentCycleEpisodeProgressSelection(episode, parent, `${alias}Progress`),
	episodeNumber: selectedField(propertyNumber(episode, "episodeNumber"), Schema.Finite),
	runtime: selectedField(propertyNumber(episode, "runtime"), Schema.NullOr(Schema.Finite)),
	airingAt: selectedField(episodeReleaseTime(episode).instant, Schema.NullOr(IsoDateString)),
	publishDate: selectedField(propertyText(episode, "publishDate"), Schema.NullOr(Schema.String)),
	description: selectedField(propertyText(episode, "description"), Schema.NullOr(Schema.String)),
	state: selectedField(
		episodeDisplayStateExpression(episode, parent, alias),
		EpisodeLifecycleStateSchema,
	),
	airingSourceUrl: selectedField(
		kind === "show" ? propertyText(episode, "airingSourceUrl") : literal(null),
		Schema.NullOr(Schema.String),
	),
});

/**
 * Aired and upcoming totals, watched totals and watched minutes for the episodes one scope selects.
 * Watched is judged by display state against the episodic parent.
 */
export const episodicScopedCoverageSelection = (input: {
	readonly alias: string;
	readonly parent: Table;
	readonly scope: (episode: Table) => {
		readonly where: ReturnType<typeof and>;
		readonly joins: ReturnType<typeof join>[];
	};
}) => {
	const episode = table("entity", `${input.alias}Episode`);
	const scope = input.scope(episode);
	const joins = scope.joins;
	const where = and(scope.where, episodeHasAired(episode));
	const isWatched = and(
		where,
		eq(
			episodeDisplayStateExpression(episode, input.parent, `${input.alias}State`),
			literal("complete"),
		),
	);
	return {
		episodeTotal: selectedField(count(episode, { joins, where }), Schema.Finite),
		watchedTotal: selectedField(count(episode, { joins, where: isWatched }), Schema.Finite),
		upcomingTotal: selectedField(
			count(episode, { joins, where: and(scope.where, episodeIsUpcoming(episode)) }),
			Schema.Finite,
		),
	};
};

/** `episodicScopedCoverageSelection` over one container's episodes. */
export const episodicCoverageSelection = (input: {
	readonly alias: string;
	readonly parent: Table;
	readonly container: Table;
	readonly relationshipSlug: string;
	readonly episodeSchemaSlug: string;
}) =>
	episodicScopedCoverageSelection({
		alias: input.alias,
		parent: input.parent,
		scope: (episode) => episodeTraversal({ ...input, episode }),
	});

/** Predicate matching episodes that belong to one parent, however the schema nests them. */
export const episodicEpisodeMembership = (
	config: EpisodicKindConfig,
	episode: Table,
	parentEntityId: ScalarExpression,
	alias: string,
) => {
	if (config.kind === "podcast") {
		const relationship = table("relationship", `${alias}Relationship`);
		return exists(relationship, {
			where: and(
				sameSchemaOwner(relationship, "relationshipSchemaPluginId", episode),
				eq(column(relationship, "targetEntityId"), column(episode, "id")),
				eq(column(relationship, "sourceEntityId"), parentEntityId),
				eq(
					column(relationship, "relationshipSchemaSlug"),
					literal(config.parentEpisodeRelationshipSlug),
				),
			),
		});
	}
	const season = table("entity", `${alias}Season`);
	const parentSeason = table("relationship", `${alias}ParentSeason`);
	const seasonEpisode = table("relationship", `${alias}SeasonEpisode`);
	return exists(parentSeason, {
		joins: [
			join("inner", season, eq(column(parentSeason, "targetEntityId"), column(season, "id"))),
			join(
				"inner",
				seasonEpisode,
				eq(column(seasonEpisode, "sourceEntityId"), column(season, "id")),
			),
		],
		where: and(
			entitySchemaIs(season, "show-season"),
			sameSchemaOwner(season, "entitySchemaPluginId", episode),
			sameSchemaOwner(parentSeason, "relationshipSchemaPluginId", episode),
			eq(column(parentSeason, "sourceEntityId"), parentEntityId),
			eq(
				column(parentSeason, "relationshipSchemaSlug"),
				literal(config.parentSeasonRelationshipSlug),
			),
			relationshipConnects(seasonEpisode, season, episode, config.seasonEpisodeRelationshipSlug),
		),
	});
};

const ownedEpisodeCount = (config: EpisodicKindConfig, parent: Table, alias: string) => {
	const episode = table("entity", `${alias}Episode`);
	const { joins, where } = episodicEpisodeQuery(config, parent, episode, alias, "any", "all");
	return count(episode, { joins, where: and(where, mediaHasCopies(episode)) });
};

const episodePositionSelection = (episode: Table, kind: EpisodicKindConfig["kind"]) => ({
	id: selectedField(column(episode, "id"), EntityId),
	episodeNumber: selectedField(propertyNumber(episode, "episodeNumber"), Schema.Finite),
	seasonNumber: selectedField(
		kind === "show" ? propertyNumber(episode, "seasonNumber") : literal(null),
		Schema.NullOr(Schema.Finite),
	),
});

const episodicCountSelection = (counts: EpisodicEpisodeCounts) => ({
	airedEpisodes: selectedField(counts.airedEpisodes, Schema.Finite),
	watchedEpisodes: selectedField(counts.watchedEpisodes, Schema.Finite),
	upcomingEpisodes: selectedField(counts.upcomingEpisodes, Schema.Finite),
	inProgressEpisodes: selectedField(counts.inProgressEpisodes, Schema.Finite),
});

const episodicActivityEpisodeSelection = (episode: Table) => ({
	episodeId: selectedField(column(episode, "id"), EntityId),
	episodeName: selectedField(column(episode, "name"), Schema.String),
	episodeNumber: selectedField(propertyNumber(episode, "episodeNumber"), Schema.Finite),
	episodeRuntime: selectedField(propertyNumber(episode, "runtime"), Schema.NullOr(Schema.Finite)),
});

type EpisodicActivityEpisodeSelection = ReturnType<typeof episodicActivityEpisodeSelection>;

const episodicParentActivitySelection = (event: Table) => ({
	...mediaActivityEventSelection(event),
	startedOn: selectedField(propertyText(event, "startedOn"), Schema.NullOr(IsoDateString)),
	dateUnknown: selectedField(propertyBoolean(event, "dateUnknown"), Schema.NullOr(Schema.Boolean)),
	eventSchemaSlug: selectedField(
		column(event, "eventSchemaSlug"),
		Schema.Literals(mediaActivityParentSlugs),
	),
});

const episodicParentEventsQuery = (input: {
	readonly limit: number;
	readonly alias: string;
	readonly entityId: ScalarExpression;
	readonly reference: PluginIdentityReference;
}) =>
	mediaEntityEventsQuery({
		...input,
		slugs: mediaActivityParentSlugs,
		selection: episodicParentActivitySelection,
	});

const episodicEpisodeMember = (
	input: {
		readonly alias: string;
		readonly entityId: ScalarExpression;
		readonly config: EpisodicKindConfig;
		readonly reference: PluginIdentityReference;
	},
	episode: Table,
) =>
	and(
		entitySchemaPredicate(episode, input.config.episodeSchemaSlug, input.reference),
		episodicEpisodeMembership(input.config, episode, input.entityId, `${input.alias}Member`),
	);

const episodicEpisodeEventScope = (
	input: Parameters<typeof episodicEpisodeMember>[0],
	event: Table,
	episode: Table,
	slugs: readonly string[],
) => ({
	joins: [join("inner", episode, eq(column(event, "entityId"), column(episode, "id")))],
	where: and(
		schemaOwnerPredicate(event, "eventSchemaPluginId", input.reference),
		eventSchemaIsOneOf(event, slugs),
		episodicEpisodeMember(input, episode),
	),
});

const seasonReviewPredicate = (event: Table, season: Table, reference: PluginIdentityReference) =>
	and(
		eq(column(event, "eventSchemaSlug"), literal("review")),
		entitySchemaPredicate(season, "show-season", reference),
		schemaOwnerPredicate(event, "eventSchemaPluginId", reference),
	);

const seasonRelationshipPredicate = (
	relationship: Table,
	season: Table,
	parentId: ScalarExpression,
	reference: PluginIdentityReference,
) =>
	and(
		eq(column(relationship, "targetEntityId"), column(season, "id")),
		eq(column(relationship, "sourceEntityId"), parentId),
		relationshipSchemaPredicate(
			relationship,
			showEpisodicKindConfig.parentSeasonRelationshipSlug,
			reference,
		),
	);

const seasonReviewSelection = (event: Table, season: Table) => ({
	...mediaReviewEventSelection(event),
	seasonId: selectedField(column(season, "id"), EntityId),
	seasonName: selectedField(column(season, "name"), Schema.String),
	seasonNumber: selectedField(propertyNumber(season, "seasonNumber"), Schema.Finite),
});

const episodicSeasonReviewEventsQuery = (input: {
	readonly limit: number;
	readonly alias: string;
	readonly entityId: ScalarExpression;
	readonly reference: PluginIdentityReference;
}) => {
	const event = table("event", `${input.alias}Event`);
	const season = table("entity", `${input.alias}Season`);
	const relationship = table("relationship", `${input.alias}Relationship`);
	return selectedRows(event, {
		limit: input.limit,
		orderBy: eventOrderDescending(event),
		selection: seasonReviewSelection(event, season),
		where: seasonReviewPredicate(event, season, input.reference),
		joins: [
			join("inner", season, eq(column(event, "entityId"), column(season, "id"))),
			join(
				"inner",
				relationship,
				seasonRelationshipPredicate(relationship, season, input.entityId, input.reference),
			),
		],
	});
};

export const mediaSeasonHistory = (reference: PluginIdentityReference) => {
	const relationship = table("relationship", "historyShowSeason");
	const season = seasonReviewSelection(historyEvent, historySubject);
	return historyProjection({
		kind: "season",
		selection: season,
		map: seasonReviewEvent,
		classify: eq(column(historySubject, "entitySchemaSlug"), literal("show-season")),
		where: and(
			seasonReviewPredicate(historyEvent, historySubject, reference),
			exists(relationship, {
				where: seasonRelationshipPredicate(
					relationship,
					historySubject,
					mediaEntityParameters.value("entityId"),
					reference,
				),
			}),
		),
	});
};

const episodicEpisodeEventSelection = (event: Table, episode: Table) => ({
	...mediaActivityEventSelection(event),
	...episodicActivityEpisodeSelection(episode),
	progressPercent: selectedField(
		propertyNumber(event, "progressPercent"),
		Schema.NullOr(Schema.Finite),
	),
	eventSchemaSlug: selectedField(
		column(event, "eventSchemaSlug"),
		Schema.Literals(episodicHistorySlugs),
	),
	consumptionMinutes: selectedField(
		conditional(
			and(
				consumptionReady(event),
				eq(
					coalesce(castBoolean(consumptionValue(event, "minutes", "missing")), literal(false)),
					literal(false),
				),
			),
			consumptionAmount(event, "minutes"),
			literal(null),
		),
		Schema.NullOr(Schema.Finite),
	),
});

const episodicEpisodeEventsQuery = <const EpisodeFields extends SelectedSelection>(input: {
	readonly limit: number;
	readonly alias: string;
	readonly entityId: ScalarExpression;
	readonly config: EpisodicKindConfig;
	readonly reference: PluginIdentityReference;
	readonly episodeFields: (episode: Table) => EpisodeFields;
}) => {
	const event = table("event", `${input.alias}Event`);
	const episode = table("entity", `${input.alias}Episode`);
	return selectedRows(event, {
		...episodicEpisodeEventScope(input, event, episode, episodicEpisodeSlugs),
		limit: input.limit,
		orderBy: eventOrderDescending(event),
		selection: {
			...episodicEpisodeEventSelection(event, episode),
			...input.episodeFields(episode),
		},
	});
};

export const mediaEpisodeHistory = <const EpisodeFields extends SelectedSelection, Episode>(input: {
	readonly reference: PluginIdentityReference;
	readonly configs: readonly EpisodicKindConfig[];
	readonly episodeFields: (episode: Table) => EpisodeFields;
	readonly activityEpisode: (
		row: SelectedRow<EpisodeFields & EpisodicActivityEpisodeSelection>,
	) => Episode;
}) =>
	historyProjection({
		kind: "episode",
		map: (row) => ({ ...row, kind: "episode" as const, episode: input.activityEpisode(row) }),
		classify: or(
			...input.configs.map((kind) => entitySchemaIs(historySubject, kind.episodeSchemaSlug)),
		),
		selection: {
			...episodicEpisodeEventSelection(historyEvent, historySubject),
			...input.episodeFields(historySubject),
		},
		where: and(
			schemaOwnerPredicate(historyEvent, "eventSchemaPluginId", input.reference),
			eventSchemaIsOneOf(historyEvent, episodicHistorySlugs),
			or(
				...input.configs.map((kind) =>
					episodicEpisodeMember(
						{
							config: kind,
							reference: input.reference,
							alias: `history${kind.kind}`,
							entityId: mediaEntityParameters.value("entityId"),
						},
						historySubject,
					),
				),
			),
		),
	});

const episodicEpisodeProgressQuery = <const EpisodeFields extends SelectedSelection>(input: {
	readonly limit: number;
	readonly alias: string;
	readonly entityId: ScalarExpression;
	readonly config: EpisodicKindConfig;
	readonly reference: PluginIdentityReference;
	readonly orderProperties: readonly string[];
	readonly episodeFields: (episode: Table) => EpisodeFields;
}) => {
	const episode = table("entity", `${input.alias}Episode`);
	const parent = table("entity", `${input.alias}Parent`);
	const event = table("event", `${input.alias}Event`);
	const probe = table("event", `${input.alias}Probe`);
	const isProgressOf = (candidate: Table) =>
		and(
			eq(column(candidate, "entityId"), column(episode, "id")),
			schemaOwnerPredicate(candidate, "eventSchemaPluginId", input.reference),
			eq(column(candidate, "eventSchemaSlug"), literal("progress")),
		);
	return selectedRows(episode, {
		limit: input.limit,
		joins: [join("inner", parent, entityId(parent, input.entityId))],
		selection: { ...episodicActivityEpisodeSelection(episode), ...input.episodeFields(episode) },
		orderBy: [
			...input.orderProperties.map((property) => ascending(propertyNumber(episode, property))),
			ascending(propertyNumber(episode, "episodeNumber")),
			ascending(column(episode, "id")),
		],
		where: and(
			entitySchemaPredicate(episode, input.config.episodeSchemaSlug, input.reference),
			exists(probe, { where: isProgressOf(probe) }),
			schemaOwnerPredicate(parent, "entitySchemaPluginId", input.reference),
			eq(
				episodeDisplayStateExpression(episode, parent, `${input.alias}State`),
				literal("in_progress"),
			),
			episodicEpisodeMembership(input.config, episode, input.entityId, `${input.alias}Member`),
		),
		include: {
			milestone: selectedInclude(event, {
				limit: 1,
				where: isProgressOf(event),
				orderBy: eventOrderDescending(event),
				selection: {
					...mediaEventSnapshotSelection(event),
					createdAt: selectedField(column(event, "createdAt"), IsoDateString),
					consumedOn: selectedField(propertyJson(event, "consumedOn"), ConsumedOnSelection),
					progressPercent: selectedField(
						propertyNumber(event, "progressPercent"),
						Schema.NullOr(Schema.Finite),
					),
					consumptionMinutes: selectedField(
						conditional(
							and(
								consumptionReady(event),
								eq(
									coalesce(
										castBoolean(consumptionValue(event, "minutes", "missing")),
										literal(false),
									),
									literal(false),
								),
							),
							consumptionAmount(event, "minutes"),
							literal(null),
						),
						Schema.NullOr(Schema.Finite),
					),
				},
			}),
		},
	});
};

/** Reviews linked to watch days inline; more mark the activity partial and defer to History. */
const WATCH_DAY_REVIEW_LIMIT = 100;

type EpisodicWatchDayInput = {
	readonly limit: number;
	readonly alias: string;
	readonly entityId: ScalarExpression;
	readonly config: EpisodicKindConfig;
	readonly reference: PluginIdentityReference;
	readonly timeZone: Parameters<typeof dateBucket>[1]["timeZone"];
};

const episodicWatchDay = (event: Table, timeZone: EpisodicWatchDayInput["timeZone"]) =>
	conditional(
		eq(castText(consumptionValue(event, "attribution", "kind")), literal("date")),
		castText(consumptionValue(event, "attribution", "value")),
		castText(localDate(column(event, "occurredAt"), { timeZone })),
	);

/** Whether a record is a finished watch that belongs to the day it is dated to. */
const countsOnWatchDay = (event: Table) =>
	and(
		eq(column(event, "eventSchemaSlug"), literal("complete")),
		consumptionReady(event),
		gt(consumptionNumber(event, "episodeCompletions"), literal(0)),
		or(
			isNull(propertyBoolean(event, "dateUnknown")),
			eq(propertyBoolean(event, "dateUnknown"), literal(false)),
		),
	);

const episodicWatchDayScope = (input: EpisodicWatchDayInput, event: Table, episode: Table) => ({
	day: selectedField(episodicWatchDay(event, input.timeZone), Schema.String),
	joins: [join("inner", episode, eq(column(event, "entityId"), column(episode, "id")))],
	where: and(
		entitySchemaPredicate(episode, input.config.episodeSchemaSlug, input.reference),
		schemaOwnerPredicate(event, "eventSchemaPluginId", input.reference),
		countsOnWatchDay(event),
		episodicEpisodeMembership(input.config, episode, input.entityId, `${input.alias}Member`),
	),
});

const episodicWatchDaysQuery = <const EpisodeFields extends SelectedSelection>(
	input: EpisodicWatchDayInput & {
		readonly orderProperties: readonly string[];
		readonly episodeFields: (episode: Table) => EpisodeFields;
	},
) => {
	const event = table("event", `${input.alias}Event`);
	const episode = table("entity", `${input.alias}Episode`);
	const { day, joins, where } = episodicWatchDayScope(input, event, episode);
	return selectedAggregate(event, {
		where,
		joins,
		limit: input.limit,
		orderBy: [
			groupDescending("day"),
			...input.orderProperties.map(groupAscending),
			groupAscending("episodeNumber"),
		],
		groupBy: {
			day,
			...input.episodeFields(episode),
			episodeId: selectedField(column(episode, "id"), EntityId),
			episodeName: selectedField(column(episode, "name"), Schema.String),
			episodeNumber: selectedField(propertyNumber(episode, "episodeNumber"), Schema.Finite),
			runtime: selectedField(propertyNumber(episode, "runtime"), Schema.NullOr(Schema.Finite)),
		},
		measures: {
			lastWatchedAt: selectedMeasure(
				{ function: "maximum", expr: column(event, "occurredAt") },
				IsoDateString,
			),
			minutes: selectedMeasure(
				{ function: "sum", expr: consumptionAmount(event, "minutes") },
				Schema.NullOr(Schema.Finite),
			),
			missing: selectedMeasure(
				{
					function: "sum",
					expr: conditional(
						eq(castBoolean(consumptionValue(event, "minutes", "missing")), literal(true)),
						literal(1),
						literal(0),
					),
				},
				Schema.NullOr(Schema.Finite),
			),
		},
	});
};

/** The sources each episode was watched on per watch day, one row per source. */
const episodicWatchDaySourcesQuery = (input: EpisodicWatchDayInput) => {
	const event = table("event", `${input.alias}Event`);
	const episode = table("entity", `${input.alias}Episode`);
	const source = jsonElementsJoin(
		"inner",
		`${input.alias}Source`,
		propertyJson(event, "consumedOn"),
	);
	const { day, joins, where } = episodicWatchDayScope(input, event, episode);
	return selectedAggregate(event, {
		where,
		limit: input.limit,
		joins: [...joins, source],
		measures: { watches: selectedMeasure({ function: "count" }, Schema.Finite) },
		orderBy: [groupDescending("day"), groupAscending("episodeId"), groupAscending("source")],
		groupBy: {
			day,
			episodeId: selectedField(column(episode, "id"), EntityId),
			source: selectedField(castText(column(source, "value")), Schema.String),
		},
	});
};

/** The watch-day completions that reviews name, keyed like the watch days they belong to. */
const episodicWatchDayReviewsQuery = (input: EpisodicWatchDayInput) => {
	const review = table("event", `${input.alias}Review`);
	const event = table("event", `${input.alias}Event`);
	const episode = table("entity", `${input.alias}Episode`);
	const { day, joins, where } = episodicWatchDayScope(input, event, episode);
	return selectedRows(review, {
		limit: input.limit,
		orderBy: eventOrderDescending(review),
		joins: [
			join("inner", event, eq(column(event, "id"), propertyText(review, "consumptionEventId"))),
			...joins,
		],
		selection: {
			day,
			id: selectedField(column(event, "id"), EventId),
			episodeId: selectedField(column(episode, "id"), EntityId),
		},
		where: and(
			where,
			schemaOwnerPredicate(review, "eventSchemaPluginId", input.reference),
			eq(column(review, "eventSchemaSlug"), literal("review")),
		),
	});
};

const episodicWatchRecordsParameters = parameters({
	fields: {
		episodeEntityIds: {
			type: "array",
			validation: { required: true },
			description: "Episodes to read",
			label: catalogMessage("query-parameter.episodes"),
			items: {
				type: "string",
				description: "Selected ID",
				label: catalogMessage("query-parameter.id"),
			},
		},
	},
});

/** What is stored about watching some episodes, latest first, with the watch day a record counts on. */
export const episodicWatchRecordsRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const event = table("event", "watchRecordEvent");
	return defineRecipe({
		map: ({ records }) => Result.succeed(records),
		parameters: episodicWatchRecordsParameters.schema,
		queries: {
			records: selectedRows(event, {
				limit: 100,
				orderBy: eventOrderDescending(event),
				where: and(
					schemaOwnerPredicate(event, "eventSchemaPluginId", structural.reference),
					eventSchemaIsOneOf(event, ["complete", "progress"]),
					inArray(
						column(event, "entityId"),
						episodicWatchRecordsParameters.list("episodeEntityIds"),
					),
				),
				selection: {
					...mediaEventSnapshotSelection(event),
					eventSchemaSlug: selectedField(
						column(event, "eventSchemaSlug"),
						Schema.Literals(["complete", "progress"]),
					),
					day: selectedField(
						conditional(
							countsOnWatchDay(event),
							episodicWatchDay(event, reportingTimeZone),
							literal(null),
						),
						Schema.NullOr(Schema.String),
					),
				},
			}),
		},
	});
};

type EpisodicEpisodeRows<ExtraFields extends SelectedSelection> = {
	readonly alias: string;
	readonly relationshipSlug: string;
	readonly episodeSchemaSlug: string;
	/** Set when the container is not the episodic parent itself but hangs off it, like a season. */
	readonly parentRelationshipSlug?: string;
	readonly extraFields: (episode: Table) => ExtraFields;
};

const episodicEpisodeRows = <const ExtraFields extends SelectedSelection>(
	input: EpisodicEpisodeRows<ExtraFields>,
	reference: PluginIdentityReference,
) => {
	const episode = table("entity", `${input.alias}Episode`);
	const parent = table("entity", `${input.alias}Parent`);
	const relationship = table("relationship", `${input.alias}Relationship`);
	const parentRelationship = table("relationship", `${input.alias}ParentRelationship`);
	const containerId = column(relationship, "sourceEntityId");
	const parentJoins =
		input.parentRelationshipSlug === undefined
			? [join("inner", parent, eq(column(parent, "id"), containerId))]
			: [
					join(
						"inner",
						parentRelationship,
						and(
							schemaOwnerPredicate(parentRelationship, "relationshipSchemaPluginId", reference),
							eq(column(parentRelationship, "targetEntityId"), containerId),
							eq(
								column(parentRelationship, "relationshipSchemaSlug"),
								literal(input.parentRelationshipSlug),
							),
						),
					),
					join(
						"inner",
						parent,
						eq(column(parent, "id"), column(parentRelationship, "sourceEntityId")),
					),
				];
	return {
		parent,
		episode,
		containerId,
		joins: [
			join(
				"inner",
				relationship,
				eq(column(relationship, "targetEntityId"), column(episode, "id")),
			),
			...parentJoins,
		],
		selection: {
			...episodicEpisodeSelection(
				episode,
				parent,
				`${input.alias}State`,
				input.episodeSchemaSlug === "show-episode" ? "show" : "podcast",
			),
			...input.extraFields(episode),
		},
		where: (which: ReturnType<typeof and>) =>
			and(
				entitySchemaPredicate(episode, input.episodeSchemaSlug, reference),
				schemaOwnerPredicate(parent, "entitySchemaPluginId", reference),
				which,
				relationshipSchemaPredicate(relationship, input.relationshipSlug, reference),
			),
	};
};

/**
 * Episodes of one container as a top-level row query, so the list pages by cursor.
 * A nested include would only expose `hasMore`.
 */
export const episodicEpisodesRecipe =
	<const ExtraFields extends SelectedSelection>(
		input: EpisodicEpisodeRows<ExtraFields> & { readonly order: "asc" | "desc" },
	) =>
	(structural: { readonly reference: PluginIdentityReference }) => {
		const args = mediaEpisodeParameters;
		const { joins, where, episode, selection, containerId } = episodicEpisodeRows(
			input,
			structural.reference,
		);
		const direction = input.order === "asc" ? ascending : descending;
		return defineRecipe({
			parameters: args.schema,
			map: ({ episodes }) => Result.succeed(episodes),
			queries: {
				episodes: selectedRows(episode, {
					joins,
					selection,
					limit: 20,
					where: where(eq(containerId, args.value("containerId"))),
					orderBy: [
						direction(propertyNumber(episode, "episodeNumber")),
						direction(column(episode, "id")),
					],
				}),
			},
		});
	};

/** One episode by its id, with the parent that a page about it opens and the container inside it. */
export const episodicEpisodeRecipe =
	<const ExtraFields extends SelectedSelection>(input: EpisodicEpisodeRows<ExtraFields>) =>
	(structural: { readonly reference: PluginIdentityReference }) => {
		const args = mediaEntityParameters;
		const { joins, where, parent, episode, selection, containerId } = episodicEpisodeRows(
			input,
			structural.reference,
		);
		return defineRecipe({
			parameters: args.schema,
			map: ({ opened }) => Result.succeed(opened ?? null),
			queries: {
				opened: selectedOptionalRow(episode, {
					joins,
					where: where(entityId(episode, args.value("entityId"))),
					orderBy: [ascending(containerId), ascending(column(parent, "id"))],
					selection: {
						...selection,
						isCustom: mediaIsCustom(parent),
						containerId: selectedField(containerId, EntityId),
						parentId: selectedField(column(parent, "id"), EntityId),
					},
				}),
			},
		});
	};

/** Coverage for a parent that holds its episodes directly, as one row on the parent itself. */
export const episodicParentCoverageQuery =
	(config: {
		readonly slug: string;
		readonly alias: string;
		readonly relationshipSlug: string;
		readonly episodeSchemaSlug: string;
	}) =>
	(input: {
		readonly limit: number;
		readonly entityId: ScalarExpression;
		readonly reference: PluginIdentityReference;
	}) => {
		const parent = table("entity", `${config.alias}CoverageParent`);
		return selectedRows(parent, {
			limit: input.limit,
			orderBy: [ascending(column(parent, "id"))],
			where: and(
				entitySchemaPredicate(parent, config.slug, input.reference),
				entityId(parent, input.entityId),
			),
			selection: {
				id: selectedField(column(parent, "id"), EntityId),
				...episodicCoverageSelection({
					parent,
					container: parent,
					alias: `${config.alias}Coverage`,
					relationshipSlug: config.relationshipSlug,
					episodeSchemaSlug: config.episodeSchemaSlug,
				}),
			},
		});
	};

type EpisodicCoverageRows<Row> = {
	readonly items: readonly Row[];
	readonly pageInfo: { readonly hasMore: boolean };
};

type EpisodicOverviewInput = {
	readonly peopleLimit: number;
	readonly companyLimit: number;
	readonly entityId: ScalarExpression;
	readonly recommendationLimit: number;
	readonly reference: PluginIdentityReference;
};

const watchDayKey = (row: { readonly day: string; readonly episodeId: string }) =>
	JSON.stringify([row.day, row.episodeId]);

/** The episodic counterpart of `mediaFlatRecipes`: everything a parent shares above its episodes. */
const seasonReviewEvent = <
	Row extends {
		readonly seasonId: string;
		readonly seasonName: string;
		readonly seasonNumber: number;
	},
>({
	seasonId,
	seasonName,
	seasonNumber,
	...row
}: Row) => ({
	...row,
	kind: "season" as const,
	eventSchemaSlug: "review" as const,
	season: { id: seasonId, seasonNumber, name: seasonName },
});

export const mediaEpisodicRecipes = <
	const SummaryFields extends SelectedSelection,
	const PresentationFields extends SelectedSelection,
	const EpisodeFields extends SelectedSelection,
	CoverageRow extends { readonly id: string },
	Episode,
	const ExtraOverviewQueries extends MediaExtraQueries,
>(config: {
	readonly slug: string;
	readonly alias: string;
	readonly config: EpisodicKindConfig;
	readonly orderProperties: readonly string[];
	readonly summaryFields: (entity: Table) => SummaryFields;
	readonly episodeFields: (episode: Table) => EpisodeFields;
	readonly presentationFields: (entity: Table) => PresentationFields;
	readonly extraOverviewQueries: (input: EpisodicOverviewInput) => ExtraOverviewQueries;
	readonly activityEpisode: (
		row: SelectedRow<EpisodeFields & EpisodicActivityEpisodeSelection>,
	) => Episode;
	readonly coverageQuery: (input: {
		readonly limit: number;
		readonly entityId: ScalarExpression;
		readonly reference: PluginIdentityReference;
	}) => SelectedQuery<EpisodicCoverageRows<CoverageRow>>;
}) => {
	const summaryRecipe = (structural: { readonly reference: PluginIdentityReference }) => {
		const input = {
			...mediaDetailLimits,
			timeZone: reportingTimeZone,
			reference: structural.reference,
			entityId: mediaEntityParameters.value("entityId"),
		};
		return defineRecipe({
			parameters: mediaEntityParameters.schema,
			map: ({ summary, requested }) =>
				mediaSummaryResult({
					requested,
					summary: summary && { ...summary, nextUp: summary.nextUp.items[0] ?? null },
				}),
			queries: mediaSummaryQueries({
				...input,
				slug: config.slug,
				include: (entity) => ({
					genres: mediaGenresInclude(entity, config.slug, input.reference),
					nextUp: episodicNextUpInclude(config.config, entity, (episode) => ({
						...episodicEpisodeSelection(
							episode,
							entity,
							`${config.alias}NextUpState`,
							config.config.kind,
						),
						...config.episodeFields(episode),
					})),
				}),
				selection: (entity, provider) => {
					const lifecycle = episodicLifecycleExpressions(
						config.config,
						entity,
						`${config.alias}SummaryLifecycle`,
					);
					return {
						...mediaSummarySelection(entity, provider),
						state: selectedField(lifecycle.state, EpisodicLifecycleStateSchema),
						totalEpisodes: selectedField(
							propertyNumber(entity, "totalEpisodes"),
							Schema.NullOr(Schema.Finite),
						),
						...episodicCountSelection(
							episodicEpisodeCounts(
								config.config,
								entity,
								`${config.alias}Summary`,
								lifecycle.aired,
							),
						),
						ownedEpisodes: selectedField(
							ownedEpisodeCount(config.config, entity, `${config.alias}Owned`),
							Schema.Finite,
						),
						...config.summaryFields(entity),
					};
				},
			}),
		});
	};
	const overviewRecipe = (structural: { readonly reference: PluginIdentityReference }) => {
		const input = {
			...mediaDetailLimits,
			timeZone: reportingTimeZone,
			reference: structural.reference,
			entityId: mediaEntityParameters.value("entityId"),
		};
		return defineRecipe({
			parameters: mediaEntityParameters.schema,
			queries: {
				...mediaOverviewQueries({ ...input, slug: config.slug }),
				...config.extraOverviewQueries(input),
			},
		});
	};
	const activityRecipe = (structural: { readonly reference: PluginIdentityReference }) => {
		const input = {
			...mediaDetailLimits,
			timeZone: reportingTimeZone,
			reference: structural.reference,
			entityId: mediaEntityParameters.value("entityId"),
		};
		const parent = table("entity", `${config.alias}ActivityEntity`);
		const watchEvent = table("event", `${config.alias}WatchCountEvent`);
		const consumptionEpisode = table("entity", `${config.alias}ConsumptionEpisode`);
		const consumptionScope = and(
			schemaOwnerPredicate(watchEvent, "eventSchemaPluginId", input.reference),
			consumptionRows(watchEvent),
			or(
				eq(column(watchEvent, "entityId"), column(parent, "id")),
				eq(column(watchEvent, "sessionEntityId"), column(parent, "id")),
				and(
					isNull(column(watchEvent, "sessionEntityId")),
					exists(consumptionEpisode, {
						where: and(
							eq(column(consumptionEpisode, "id"), column(watchEvent, "entityId")),
							entitySchemaPredicate(
								consumptionEpisode,
								config.config.episodeSchemaSlug,
								input.reference,
							),
							episodicEpisodeMembership(
								config.config,
								consumptionEpisode,
								input.entityId,
								`${config.alias}ConsumptionMember`,
							),
						),
					}),
				),
			),
		);
		const historyCountEvent = table("event", `${config.alias}HistoryCountEvent`);
		const historyEpisode = table("entity", `${config.alias}HistoryCountEpisode`);
		return defineRecipe({
			parameters: mediaEntityParameters.schema,
			queries: {
				collectionEvents: mediaCollectionEventsQuery({
					entityId: input.entityId,
					limit: input.collectionEventLimit,
				}),
				coverage: config.coverageQuery({
					entityId: input.entityId,
					reference: input.reference,
					limit: input.coverageLimit,
				}),
				parentEvents: episodicParentEventsQuery({
					entityId: input.entityId,
					reference: input.reference,
					limit: input.parentEventLimit,
					alias: `${config.alias}ParentEvent`,
				}),
				seasonEvents: episodicSeasonReviewEventsQuery({
					entityId: input.entityId,
					reference: input.reference,
					limit: input.episodeEventLimit,
					alias: `${config.alias}SeasonEvent`,
				}),
				watchDaySources: episodicWatchDaySourcesQuery({
					config: config.config,
					entityId: input.entityId,
					timeZone: input.timeZone,
					reference: input.reference,
					limit: input.watchDayLimit,
					alias: `${config.alias}WatchDaySource`,
				}),
				watchDayReviews: episodicWatchDayReviewsQuery({
					config: config.config,
					entityId: input.entityId,
					timeZone: input.timeZone,
					reference: input.reference,
					limit: WATCH_DAY_REVIEW_LIMIT,
					alias: `${config.alias}WatchDayReview`,
				}),
				episodeEvents: episodicEpisodeEventsQuery({
					config: config.config,
					entityId: input.entityId,
					reference: input.reference,
					limit: input.episodeEventLimit,
					episodeFields: config.episodeFields,
					alias: `${config.alias}EpisodeEvent`,
				}),
				episodeProgress: episodicEpisodeProgressQuery({
					config: config.config,
					entityId: input.entityId,
					reference: input.reference,
					limit: input.episodeProgressLimit,
					episodeFields: config.episodeFields,
					orderProperties: config.orderProperties,
					alias: `${config.alias}EpisodeProgress`,
				}),
				watchDays: episodicWatchDaysQuery({
					config: config.config,
					entityId: input.entityId,
					timeZone: input.timeZone,
					reference: input.reference,
					limit: input.watchDayLimit,
					alias: `${config.alias}WatchDay`,
					episodeFields: config.episodeFields,
					orderProperties: config.orderProperties,
				}),
				totals: selectedOptionalRow(parent, {
					orderBy: [ascending(column(parent, "id"))],
					where: and(
						entitySchemaPredicate(parent, config.slug, input.reference),
						entityId(parent, input.entityId),
					),
					selection: {
						...consumptionTotalsSelection({
							event: watchEvent,
							scope: consumptionScope,
							reference: input.reference,
							unit: mediaTotalsUnit(config.slug),
						}),
						...episodicScopedCoverageSelection({
							parent,
							alias: `${config.alias}Headline`,
							scope: (episode) => {
								const regular = episodicEpisodeQuery(
									config.config,
									parent,
									episode,
									`${config.alias}HeadlineScope`,
									"any",
								);
								return { joins: regular.joins, where: regular.where };
							},
						}),
						historyEventCount: selectedField(
							count(
								historyCountEvent,
								episodicEpisodeEventScope(
									{ ...input, config: config.config, alias: `${config.alias}HistoryCount` },
									historyCountEvent,
									historyEpisode,
									episodicHistorySlugs,
								),
							),
							Schema.Finite,
						),
					},
				}),
			},
			map: ({
				totals,
				coverage,
				watchDays,
				parentEvents,
				seasonEvents,
				episodeEvents,
				watchDayReviews,
				watchDaySources,
				episodeProgress,
				collectionEvents,
			}) => {
				const events = [
					...parentEvents.items.map((row) => ({ ...row, kind: "parent" as const })),
					...episodeEvents.items.map((row) => ({
						id: row.id,
						text: row.text,
						rating: row.rating,
						progressPercent: null,
						entityId: row.entityId,
						isSpoiler: row.isSpoiler,
						createdAt: row.createdAt,
						timeSpent: row.timeSpent,
						kind: "episode" as const,
						properties: row.properties,
						occurredAt: row.occurredAt,
						consumedOn: row.consumedOn,
						eventSchemaSlug: "review" as const,
						sessionEntityId: row.sessionEntityId,
						episode: config.activityEpisode(row),
						consumptionMinutes: row.consumptionMinutes,
					})),
					...episodeProgress.items.flatMap((row) =>
						row.milestone.items.map((milestone) => ({
							...milestone,
							text: null,
							rating: null,
							timeSpent: null,
							isSpoiler: null,
							kind: "episode" as const,
							eventSchemaSlug: "progress" as const,
							episode: config.activityEpisode(row),
						})),
					),
					...seasonEvents.items.map(seasonReviewEvent),
					...collectionEvents.items.map(mediaCollectionActivityEvent),
				];
				const eventIdsByWatchDay = new Map<string, string[]>();
				for (const reviewed of watchDayReviews.items) {
					const key = watchDayKey(reviewed);
					eventIdsByWatchDay.set(key, [...(eventIdsByWatchDay.get(key) ?? []), reviewed.id]);
				}
				const sourcesByWatchDay = new Map<string, string[]>();
				for (const watched of watchDaySources.items) {
					const key = watchDayKey(watched);
					sourcesByWatchDay.set(key, [...(sourcesByWatchDay.get(key) ?? []), watched.source]);
				}
				const days = watchDays.items.map((row) => ({
					...row,
					day: row.day,
					minutes: (row.missing ?? 0) > 0 ? null : row.minutes,
					eventIds: eventIdsByWatchDay.get(watchDayKey(row)) ?? [],
					consumedOn: sourcesByWatchDay.get(watchDayKey(row)) ?? [],
				}));
				const displayedWatches = new Set(
					days.map((row) => JSON.stringify([row.day, row.episodeId])),
				).size;
				return Result.succeed({
					watchDays: days,
					coverage: coverage.items,
					watchCount: totals?.completionCount ?? 0,
					consumptionMinutes: totals?.consumedAmount ?? 0,
					consumptionMissing: totals?.unknownAmountCount ?? 0,
					events: events.sort(compareMediaActivityDescending),
					consumptionProcessing: totals?.consumptionProcessing ?? "ready",
					headline: {
						watched: totals?.watchedTotal ?? 0,
						total:
							(totals?.episodeTotal ?? 0) + (totals?.upcomingTotal ?? 0) === 0
								? undefined
								: (totals?.episodeTotal ?? 0),
					},
					truncated:
						coverage.pageInfo.hasMore ||
						watchDays.pageInfo.hasMore ||
						parentEvents.pageInfo.hasMore ||
						seasonEvents.pageInfo.hasMore ||
						episodeEvents.pageInfo.hasMore ||
						episodeProgress.pageInfo.hasMore ||
						watchDayReviews.pageInfo.hasMore ||
						watchDaySources.pageInfo.hasMore ||
						collectionEvents.pageInfo.hasMore,
					hasMoreActivities:
						(totals?.historyEventCount ?? 0) >
							episodeEvents.items.length +
								episodeProgress.items.reduce(
									(total, row) => total + row.milestone.items.length,
									0,
								) +
								displayedWatches ||
						watchDays.pageInfo.hasMore ||
						parentEvents.pageInfo.hasMore ||
						seasonEvents.pageInfo.hasMore ||
						episodeEvents.pageInfo.hasMore ||
						episodeProgress.pageInfo.hasMore ||
						watchDayReviews.pageInfo.hasMore ||
						watchDaySources.pageInfo.hasMore ||
						collectionEvents.pageInfo.hasMore,
				});
			},
		});
	};
	const presentationEntity = table("entity", "entity");
	const presentationSummary = librarySummary(ownLibraryLink(presentationEntity), {
		kind: config.config,
		entity: presentationEntity,
		alias: `${config.alias}Presentation`,
	});
	const presentationNextUp = table("entity", `${config.alias}PresentationNextUp`);
	const presentationSource = selectedRowsSource(presentationEntity, {
		include: {
			nextUp: selectedInclude(presentationNextUp, {
				limit: 1,
				orderBy: [ascending(column(presentationNextUp, "id"))],
				selection: episodePositionSelection(presentationNextUp, config.config.kind),
				where: eq(column(presentationNextUp, "id"), presentationSummary.nextUpEpisodeId),
			}),
		},
		selection: {
			...syncedEntityIdentitySelection(presentationEntity),
			state: selectedField(presentationSummary.lifecycleState, EpisodicLifecycleStateSchema),
			...mediaPresentationImageSelection(presentationEntity),
			publishDate: selectedField(
				propertyText(presentationEntity, "publishDate"),
				Schema.NullOr(Schema.String),
			),
			publishYear: selectedField(
				propertyNumber(presentationEntity, "publishYear"),
				Schema.NullOr(Schema.Finite),
			),
			productionStatus: selectedField(
				propertyText(presentationEntity, "productionStatus"),
				Schema.NullOr(Schema.String),
			),
			...episodicCountSelection(presentationSummary),
			...config.presentationFields(presentationEntity),
		},
	});

	const peopleRecipe = mediaPeopleRecipe({ ...config, personFields: creditCharacterSelection });
	const historyRecipe = (input: { readonly reference: PluginIdentityReference }) => {
		const parent = mediaParentHistory({
			...input,
			kind: "parent",
			slugs: mediaActivityParentSlugs,
			selection: episodicParentActivitySelection,
			map: (row) => ({ ...row, kind: "parent" as const }),
		});
		const episode = mediaEpisodeHistory({ ...config, ...input, configs: [config.config] });
		const season = mediaSeasonHistory(input.reference);
		const collection = mediaCollectionHistory();
		type Projection = typeof parent | typeof season | typeof episode | typeof collection;
		return mediaEventHistoryRecipe<Result.Result.Success<ReturnType<Projection["decode"]>>>([
			parent,
			episode,
			season,
			collection,
		]);
	};
	return {
		peopleRecipe,
		summaryRecipe,
		historyRecipe,
		overviewRecipe,
		activityRecipe,
		presentationSource,
		companiesRecipe: mediaCompanyRecipe(config),
	};
};
