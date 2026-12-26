import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	castBoolean,
	coalesce,
	column,
	conditional,
	entitySchemaPredicate,
	eq,
	eventOrderDescending,
	exists,
	IsoDateString,
	join,
	literal,
	or,
	propertyBoolean,
	propertyJson,
	propertyNumber,
	propertyText,
	relationshipSchemaPredicate,
	schemaOwnerPredicate,
	selectedField,
	selectedInclude,
	type SelectedRow,
	selectedRows,
	type SelectedSelection,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { ConsumedOnSelection } from "./consumed-on";
import { consumptionAmount, consumptionReady, consumptionValue } from "./consumption-recipes";
import { entityId, type Table } from "./entity-selections";
import { episodicEpisodeMember, episodicEpisodeMembership } from "./episodic-selections";
import { historyEvent, historyProjection, historySubject } from "./history-recipes";
import {
	entitySchemaIs,
	episodeDisplayStateExpression,
	type EpisodicKindConfig,
	type ScalarExpression,
	showEpisodicKindConfig,
} from "./lifecycle-expressions";
import {
	eventSchemaIsOneOf,
	mediaActivityEventSelection,
	mediaActivityParentSlugs,
	mediaEntityEventsQuery,
	mediaEventSnapshotSelection,
	mediaReviewEventSelection,
} from "./media-recipes";
import { mediaEntityParameters } from "./query-parameters";

const episodicEpisodeSlugs = ["review"] as const;
export const episodicHistorySlugs = ["review", "progress", "complete"] as const;

const episodicActivityEpisodeSelection = (episode: Table) => ({
	episodeId: selectedField(column(episode, "id"), EntityId),
	episodeName: selectedField(column(episode, "name"), Schema.String),
	episodeNumber: selectedField(propertyNumber(episode, "episodeNumber"), Schema.Finite),
	episodeRuntime: selectedField(propertyNumber(episode, "runtime"), Schema.NullOr(Schema.Finite)),
});

export type EpisodicActivityEpisodeSelection = ReturnType<typeof episodicActivityEpisodeSelection>;

export const episodicParentActivitySelection = (event: Table) => ({
	...mediaActivityEventSelection(event),
	startedOn: selectedField(propertyText(event, "startedOn"), Schema.NullOr(IsoDateString)),
	dateUnknown: selectedField(propertyBoolean(event, "dateUnknown"), Schema.NullOr(Schema.Boolean)),
	eventSchemaSlug: selectedField(
		column(event, "eventSchemaSlug"),
		Schema.Literals(mediaActivityParentSlugs),
	),
});

export const episodicParentEventsQuery = (input: {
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

export const episodicEpisodeEventScope = (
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

export const episodicSeasonReviewEventsQuery = (input: {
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

export const episodicEpisodeEventsQuery = <const EpisodeFields extends SelectedSelection>(input: {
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

export const episodicEpisodeProgressQuery = <const EpisodeFields extends SelectedSelection>(input: {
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

export const seasonReviewEvent = <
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
