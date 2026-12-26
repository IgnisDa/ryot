import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	count,
	defineRecipe,
	entitySchemaPredicate,
	eq,
	inArray,
	join,
	literal,
	maximum,
	parameters,
	propertyJson,
	propertyNumber,
	propertyText,
	relationshipSchemaPredicate,
	selectedField,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { mediaPresentationImageSelection } from "./entity-presentations";
import {
	entityAssetSelection,
	entityId,
	syncedEntityIdentitySelection,
	type Table,
} from "./entity-selections";
import {
	episodicEpisodeRecipe,
	episodicEpisodesRecipe,
	mediaEpisodicRecipes,
} from "./episodic-recipes";
import {
	episodicCoverageSelection,
	episodicEpisodeMembership,
	episodicEpisodeSelection,
	episodicScopedCoverageSelection,
} from "./episodic-selections";
import {
	entitySchemaIs,
	relationshipConnects,
	sameSchemaOwner,
	type ScalarExpression,
	showEpisodicKindConfig,
} from "./lifecycle-expressions";
import {
	creditCharacterSelection,
	mediaEpisodeCreditsRecipe,
	mediaPeopleRecipe,
	mediaTrailerSelection,
	mediaWatchProviderSelection,
} from "./media-recipes";
import { catalogMessage } from "./messages.generated";
import { originalLanguageSelection } from "./original-language";
import { mediaEntityParameters } from "./query-parameters";
import { ShowEpisodeOrderListSchema } from "./show-episode-order";

const SHOW_SEASON_RELATIONSHIP = "show-to-show-season";

const SHOW_EPISODE_RELATIONSHIP = "show-season-to-show-episode";

const showSeasonNumber = (entity: Table) => ({
	seasonNumber: selectedField(propertyNumber(entity, "seasonNumber"), Schema.Finite),
});

const showSeasonScope = (show: Table) => {
	const season = table("entity", "presentationSeason");
	const relationship = table("relationship", "presentationShowSeason");
	return {
		season,
		joins: [
			join("inner", relationship, eq(column(relationship, "targetEntityId"), column(season, "id"))),
		],
		where: and(
			entitySchemaIs(season, "show-season"),
			sameSchemaOwner(season, "entitySchemaPluginId", show),
			sameSchemaOwner(relationship, "relationshipSchemaPluginId", show),
			eq(column(relationship, "sourceEntityId"), column(show, "id")),
			eq(column(relationship, "relationshipSchemaSlug"), literal("show-to-show-season")),
		),
	};
};

const showSeasonCount = (show: Table) => {
	const scope = showSeasonScope(show);
	return count(scope.season, scope);
};

const showSeasonMetadata = (show: Table) => {
	const scope = showSeasonScope(show);
	return {
		seasonTotal: selectedField(count(scope.season, scope), Schema.Finite),
		lastSeasonNumber: selectedField(
			maximum(scope.season, propertyNumber(scope.season, "seasonNumber"), scope),
			Schema.NullOr(Schema.Finite),
		),
	};
};

const showSeasonCoverageQuery = (input: {
	readonly limit: number;
	readonly entityId: ScalarExpression;
	readonly reference: PluginIdentityReference;
}) => {
	const season = table("entity", "coverageSeason");
	const show = table("entity", "coverageShow");
	const showSeason = table("relationship", "coverageShowSeason");
	return selectedRows(season, {
		limit: input.limit,
		orderBy: [ascending(propertyNumber(season, "seasonNumber")), ascending(column(season, "id"))],
		joins: [
			join("inner", showSeason, eq(column(showSeason, "targetEntityId"), column(season, "id"))),
			join("inner", show, eq(column(show, "id"), column(showSeason, "sourceEntityId"))),
		],
		where: and(
			entitySchemaPredicate(season, "show-season", input.reference),
			eq(column(showSeason, "sourceEntityId"), input.entityId),
			relationshipSchemaPredicate(showSeason, "show-to-show-season", input.reference),
		),
		selection: {
			id: selectedField(column(season, "id"), EntityId),
			...showSeasonNumber(season),
			...episodicCoverageSelection({
				parent: show,
				container: season,
				alias: "seasonCoverage",
				episodeSchemaSlug: "show-episode",
				relationshipSlug: SHOW_EPISODE_RELATIONSHIP,
			}),
		},
	});
};

export const showRecipes = mediaEpisodicRecipes({
	slug: "show",
	alias: "show",
	config: showEpisodicKindConfig,
	episodeFields: showSeasonNumber,
	extraOverviewQueries: () => ({}),
	orderProperties: ["seasonNumber"],
	coverageQuery: showSeasonCoverageQuery,
	presentationFields: (entity) => ({
		storedSeasons: selectedField(showSeasonCount(entity), Schema.Finite),
	}),
	activityEpisode: (row) => ({
		id: row.episodeId,
		name: row.episodeName,
		runtime: row.episodeRuntime,
		seasonNumber: row.seasonNumber,
		episodeNumber: row.episodeNumber,
	}),
	summaryFields: (entity) => ({
		...originalLanguageSelection(entity),
		...mediaTrailerSelection(entity),
		...mediaWatchProviderSelection(entity),
		totalSeasons: selectedField(
			propertyNumber(entity, "totalSeasons"),
			Schema.NullOr(Schema.Finite),
		),
	}),
});

export const showEpisodeCreditRecipes = {
	overviewRecipe: mediaEpisodeCreditsRecipe({ slug: "show-episode" }),
	peopleRecipe: mediaPeopleRecipe({ slug: "show-episode", personFields: creditCharacterSelection }),
};

const showEpisodeRows = {
	alias: "showEpisode",
	extraFields: showSeasonNumber,
	episodeSchemaSlug: "show-episode",
	relationshipSlug: SHOW_EPISODE_RELATIONSHIP,
	parentRelationshipSlug: SHOW_SEASON_RELATIONSHIP,
};

export const showEpisodeRecipe = episodicEpisodeRecipe(showEpisodeRows);

export const showSeasonEpisodesRecipe = episodicEpisodesRecipe({
	...showEpisodeRows,
	order: "asc",
});

/** The show a season belongs to, in the shape a page about something inside a title opens with. */
export const showOfSeasonRecipe = (structural: { readonly reference: PluginIdentityReference }) => {
	const args = mediaEntityParameters;
	const season = table("entity", "openedSeason");
	const show = table("entity", "openedSeasonShow");
	const relationship = table("relationship", "openedSeasonRelationship");
	return defineRecipe({
		parameters: args.schema,
		map: ({ show: row }) => Result.succeed(row ?? null),
		queries: {
			show: selectedOptionalRow(show, {
				orderBy: [ascending(column(show, "id"))],
				selection: {
					parentId: selectedField(column(show, "id"), EntityId),
					containerId: selectedField(column(season, "id"), EntityId),
				},
				where: and(
					entitySchemaPredicate(show, "show", structural.reference),
					entitySchemaPredicate(season, "show-season", structural.reference),
				),
				joins: [
					join("inner", season, entityId(season, args.value("entityId"))),
					join(
						"inner",
						relationship,
						relationshipConnects(relationship, show, season, SHOW_SEASON_RELATIONSHIP),
					),
				],
			}),
		},
	});
};

const showSeasonRows = (input: {
	readonly seasonLimit: number;
	readonly entityId: ScalarExpression;
	readonly after?: string | undefined;
	readonly reference: PluginIdentityReference;
}) => {
	const show = table("entity", "seasonShow");
	const season = table("entity", "season");
	const seasonNumber = propertyNumber(season, "seasonNumber");
	const seasonRelationship = table("relationship", "seasonRelationship");

	return selectedRows(season, {
		limit: input.seasonLimit,
		orderBy: [ascending(seasonNumber), ascending(column(season, "id"))],
		where: and(
			entitySchemaPredicate(season, "show-season", input.reference),
			relationshipConnects(seasonRelationship, show, season, SHOW_SEASON_RELATIONSHIP),
		),
		joins: [
			join("inner", show, entityId(show, input.entityId)),
			join(
				"inner",
				seasonRelationship,
				eq(column(seasonRelationship, "targetEntityId"), column(season, "id")),
			),
		],
		selection: {
			...syncedEntityIdentitySelection(season),
			...entityAssetSelection(season),
			seasonNumber: selectedField(seasonNumber, Schema.Finite),
			...mediaPresentationImageSelection(season),
			releaseDate: selectedField(propertyText(season, "releaseDate"), Schema.NullOr(Schema.String)),
			description: selectedField(propertyText(season, "description"), Schema.NullOr(Schema.String)),
			...episodicCoverageSelection({
				parent: show,
				container: season,
				alias: "seasonEpisodes",
				episodeSchemaSlug: "show-episode",
				relationshipSlug: SHOW_EPISODE_RELATIONSHIP,
			}),
		},
	});
};
export const SHOW_SEASON_LIMIT = 40;

export const showSeasonsRecipe = (structural: { readonly reference: PluginIdentityReference }) => {
	const args = parameters({
		fields: {
			entityId: {
				type: "string",
				description: "Show to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.show"),
			},
		},
	});
	const input = {
		seasonLimit: SHOW_SEASON_LIMIT,
		reference: structural.reference,
		entityId: args.value("entityId"),
	};
	const entity = table("entity", "entity");
	return defineRecipe({
		parameters: args.schema,
		map: ({ show, seasons }) => Result.succeed(show === undefined ? null : { ...show, seasons }),
		queries: {
			seasons: showSeasonRows(input),
			show: selectedOptionalRow(entity, {
				orderBy: [ascending(column(entity, "id"))],
				where: and(
					entitySchemaPredicate(entity, "show", input.reference),
					entityId(entity, input.entityId),
				),
				selection: {
					...syncedEntityIdentitySelection(entity),
					...showSeasonMetadata(entity),
					episodeOrders: selectedField(
						propertyJson(entity, "episodeOrders"),
						ShowEpisodeOrderListSchema,
					),
				},
			}),
		},
	});
};
/** Episodes of one show whose provider external id is among the requested ones. */
const showEpisodesByExternalId = (
	episode: Table,
	input: {
		readonly entityId: ScalarExpression;
		readonly reference: PluginIdentityReference;
		readonly externalIds: Parameters<typeof inArray>[1];
	},
	alias: string,
) =>
	and(
		entitySchemaPredicate(episode, "show-episode", input.reference),
		episodicEpisodeMembership(showEpisodicKindConfig, episode, input.entityId, alias),
		inArray(column(episode, "externalId"), input.externalIds),
	);

/**
 * One episode order group's episodes, selected like a season's episodes plus their external id.
 * Rows come back in season order; callers order them by their position in the group.
 */
export const showOrderEpisodesRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			entityId: {
				type: "string",
				description: "Show to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.show"),
			},
			externalIds: {
				type: "array",
				validation: { required: true },
				description: "Provider episodes to read",
				label: catalogMessage("query-parameter.episodes"),
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const input = {
		reference: structural.reference,
		entityId: args.value("entityId"),
		externalIds: args.list("externalIds"),
	};
	const episode = table("entity", "orderEpisode");
	const show = table("entity", "orderEpisodeShow");
	return defineRecipe({
		parameters: args.schema,
		map: ({ episodes }) => Result.succeed(episodes.items),
		queries: {
			episodes: selectedRows(episode, {
				limit: 100,
				joins: [join("inner", show, entityId(show, input.entityId))],
				where: showEpisodesByExternalId(episode, input, "orderEpisodeMember"),
				orderBy: [
					ascending(propertyNumber(episode, "seasonNumber")),
					ascending(propertyNumber(episode, "episodeNumber")),
					ascending(column(episode, "id")),
				],
				selection: {
					...episodicEpisodeSelection(episode, show, "orderEpisodeState", "show"),
					...showSeasonNumber(episode),
					externalId: selectedField(column(episode, "externalId"), Schema.String),
				},
			}),
		},
	});
};
/** A season header's coverage counts over one episode order group's episodes. */
export const showOrderGroupCoverageRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			entityId: {
				type: "string",
				description: "Show to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.show"),
			},
			externalIds: {
				type: "array",
				validation: { required: true },
				description: "Provider episodes to read",
				label: catalogMessage("query-parameter.episodes"),
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const input = {
		reference: structural.reference,
		entityId: args.value("entityId"),
		externalIds: args.list("externalIds"),
	};
	const show = table("entity", "orderGroupShow");
	return defineRecipe({
		parameters: args.schema,
		map: ({ coverage }) => Result.succeed(coverage ?? null),
		queries: {
			coverage: selectedOptionalRow(show, {
				orderBy: [ascending(column(show, "id"))],
				where: and(
					entitySchemaPredicate(show, "show", input.reference),
					entityId(show, input.entityId),
				),
				selection: episodicScopedCoverageSelection({
					parent: show,
					alias: "orderGroupCoverage",
					scope: (episode) => ({
						joins: [],
						where: showEpisodesByExternalId(episode, input, "orderGroupMember"),
					}),
				}),
			}),
		},
	});
};
