import { Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	column,
	count,
	entitySchemaPredicate,
	eq,
	exists,
	IsoDateString,
	join,
	literal,
	propertyNumber,
	propertyText,
	selectedField,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { syncedMediaPresentationSelection } from "./entity-presentations";
import { entityAssetSelection, type Table } from "./entity-selections";
import {
	currentCycleEpisodeProgressSelection,
	entitySchemaIs,
	episodeDisplayStateExpression,
	episodeHasAired,
	episodeIsUpcoming,
	EpisodeLifecycleStateSchema,
	episodeReleaseTime,
	type EpisodicEpisodeCounts,
	episodicEpisodeQuery,
	type EpisodicKindConfig,
	relationshipConnects,
	sameSchemaOwner,
	type ScalarExpression,
} from "./lifecycle-expressions";
import { mediaHasCopies } from "./media-copy-recipes";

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

export const ownedEpisodeCount = (config: EpisodicKindConfig, parent: Table, alias: string) => {
	const episode = table("entity", `${alias}Episode`);
	const { joins, where } = episodicEpisodeQuery(config, parent, episode, alias, "any", "all");
	return count(episode, { joins, where: and(where, mediaHasCopies(episode)) });
};

export const episodePositionSelection = (episode: Table, kind: EpisodicKindConfig["kind"]) => ({
	id: selectedField(column(episode, "id"), EntityId),
	episodeNumber: selectedField(propertyNumber(episode, "episodeNumber"), Schema.Finite),
	seasonNumber: selectedField(
		kind === "show" ? propertyNumber(episode, "seasonNumber") : literal(null),
		Schema.NullOr(Schema.Finite),
	),
});

export const episodicCountSelection = (counts: EpisodicEpisodeCounts) => ({
	airedEpisodes: selectedField(counts.airedEpisodes, Schema.Finite),
	watchedEpisodes: selectedField(counts.watchedEpisodes, Schema.Finite),
	upcomingEpisodes: selectedField(counts.upcomingEpisodes, Schema.Finite),
	inProgressEpisodes: selectedField(counts.inProgressEpisodes, Schema.Finite),
});

export const episodicEpisodeMember = (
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
