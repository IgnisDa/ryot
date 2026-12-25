import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	castText,
	column,
	conditional,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	exists,
	first,
	gt,
	inArray,
	isNotNull,
	join,
	jsonElementsJoin,
	literal,
	lt,
	measureDescending,
	neq,
	or,
	parameters,
	propertyJson,
	propertyNumber,
	propertyText,
	type Recipe,
	relationshipSchemaPredicate,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedInclude,
	selectedMeasure,
	selectedOptionalRow,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import {
	EntityId,
	IsoTimestamp,
	type PluginIdentityReference,
	uniqueIgnoringCase,
} from "@ryot-io/plugin-kit/schema";

import { entityId, syncedEntityIdentitySelection, type Table } from "./entity-selections";
import {
	currentCycleEpisodeProgressSelection,
	entitySchemaIs,
	episodeDisplayStateExpression,
	EpisodeLifecycleStateSchema,
	episodicEpisodeQuery,
	type EpisodicKindConfig,
	episodicLifecycleExpressions,
	EpisodicLifecycleStateSchema,
	episodicNextUpInclude,
	eventSlugIsOneOf,
	mediaLifecycleExpressions,
	mediaProgressSelection,
	podcastEpisodicKindConfig,
	type Predicate,
	sameSchemaOwner,
	type ScalarExpression,
	showEpisodicKindConfig,
	titleMinutes,
} from "./lifecycle-expressions";
import { mediaNumberField } from "./media-recipes";
import { builtinMediaEntitySchemaSlugs } from "./media-schema-slugs";
import { catalogMessage } from "./messages.generated";
import type { RememberedDetail } from "./remembered-lists";
import { PlatformReleaseListSchema } from "./video-game";

const NextUpSeasonNumber = Schema.NullOr(Schema.Finite);

const ENTITY_DETAIL_VALUE_LIMIT = 10;
const RECENT_DETAIL_VALUE_LIMIT = 5;
const nextUpSelection = (config: EpisodicKindConfig, parent: Table) => (episode: Table) => ({
	...currentCycleEpisodeProgressSelection(episode, parent, "logNextUpProgress"),
	runtime: mediaNumberField(episode, "runtime"),
	id: selectedField(column(episode, "id"), EntityId),
	name: selectedField(column(episode, "name"), Schema.String),
	episodeNumber: selectedField(propertyNumber(episode, "episodeNumber"), Schema.Finite),
	seasonNumber: selectedField(
		config.kind === "show" ? propertyNumber(episode, "seasonNumber") : literal(null),
		NextUpSeasonNumber,
	),
});

/** The values of a remembered detail the user recorded most recently, a list's elements one by one. */
const recentDetailValues = (input: {
	readonly alias: string;
	readonly limit: number;
	readonly onlyThisEntity: boolean;
	readonly detail: RememberedDetail;
	readonly entityId: ScalarExpression;
	readonly reference: PluginIdentityReference;
}) => {
	const event = table("event", `${input.alias}Event`);
	const eventEntity = table("entity", `${input.alias}Entity`);
	const target = table("entity", `${input.alias}Target`);
	const source =
		input.detail === "consumedOn"
			? jsonElementsJoin("inner", `${input.alias}Source`, propertyJson(event, "consumedOn"))
			: undefined;
	const value =
		source === undefined ? propertyText(event, input.detail) : castText(column(source, "value"));
	const eventEntitySlug = conditional(
		entitySchemaIs(target, "show"),
		literal("show-episode"),
		conditional(
			entitySchemaIs(target, "podcast"),
			literal("podcast-episode"),
			column(target, "entitySchemaSlug"),
		),
	);
	return selectedAggregate(event, {
		limit: input.limit,
		orderBy: [measureDescending("lastUsedAt")],
		groupBy: { value: selectedField(value, Schema.String) },
		measures: {
			lastUsedAt: selectedMeasure(
				{ function: "maximum", expr: column(event, "occurredAt") },
				Schema.NullOr(Schema.String),
			),
		},
		joins: [
			...(source === undefined ? [] : [source]),
			join("inner", eventEntity, eq(column(event, "entityId"), column(eventEntity, "id"))),
			join("inner", target, entityId(target, input.entityId)),
		],
		where: and(
			schemaOwnerPredicate(event, "eventSchemaPluginId", input.reference),
			schemaOwnerPredicate(target, "entitySchemaPluginId", input.reference),
			sameSchemaOwner(eventEntity, "entitySchemaPluginId", target),
			eq(column(eventEntity, "entitySchemaSlug"), eventEntitySlug),
			eventSlugIsOneOf(event, ["complete", "progress"]),
			...(source === undefined ? [isNotNull(value)] : []),
			...(input.onlyThisEntity
				? [
						or(
							eq(column(event, "entityId"), column(target, "id")),
							eq(column(event, "sessionEntityId"), column(target, "id")),
						),
					]
				: []),
		),
	});
};

/**
 * What the Log activity sheet needs about one media entity: its lifecycle state, progress, totals
 * for unit hints, recent `consumedOn` and platform values (this entity first, then the schema's most
 * recent), the platforms the title was released on,
 * and for shows and podcasts the next-up episode plus a show's seasons.
 */
export const mediaActivityLogContextRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			entityId: {
				type: "string",
				description: "Title to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.title"),
			},
		},
	});
	const input = { reference: structural.reference, entityId: args.value("entityId") };
	const entity = table("entity", "logEntity");
	const season = table("entity", "logSeason");
	const seasonRelationship = table("relationship", "logSeasonRelationship");
	const lifecycle = mediaLifecycleExpressions(entity, "logMedia");
	const showState = episodicLifecycleExpressions(showEpisodicKindConfig, entity, "logShow").state;
	const podcastState = episodicLifecycleExpressions(
		podcastEpisodicKindConfig,
		entity,
		"logPodcast",
	).state;
	return defineRecipe({
		parameters: args.schema,
		map: ({ target, ...recent }) => {
			if (target === undefined) {
				return Result.succeed(null);
			}
			const { seasons, showNextUp, podcastNextUp, platformReleases, ...rest } = target;
			const values = (own: typeof recent.entityConsumedOn, latest: typeof own) =>
				uniqueIgnoringCase([...own.items, ...latest.items].map((row) => row.value));
			return Result.succeed({
				...rest,
				seasons: seasons.items,
				nextUp: showNextUp.items[0] ?? podcastNextUp.items[0] ?? null,
				platforms: values(recent.entityPlatforms, recent.recentPlatforms),
				consumedOn: values(recent.entityConsumedOn, recent.recentConsumedOn),
				releasePlatforms: uniqueIgnoringCase((platformReleases ?? []).map(({ name }) => name)),
			});
		},
		queries: {
			entityPlatforms: recentDetailValues({
				...input,
				detail: "platform",
				onlyThisEntity: true,
				alias: "logEntityPlatform",
				limit: ENTITY_DETAIL_VALUE_LIMIT,
			}),
			recentPlatforms: recentDetailValues({
				...input,
				detail: "platform",
				onlyThisEntity: false,
				alias: "logRecentPlatform",
				limit: RECENT_DETAIL_VALUE_LIMIT,
			}),
			entityConsumedOn: recentDetailValues({
				...input,
				onlyThisEntity: true,
				detail: "consumedOn",
				alias: "logEntityConsumed",
				limit: ENTITY_DETAIL_VALUE_LIMIT,
			}),
			recentConsumedOn: recentDetailValues({
				...input,
				detail: "consumedOn",
				onlyThisEntity: false,
				alias: "logRecentConsumed",
				limit: RECENT_DETAIL_VALUE_LIMIT,
			}),
			target: selectedOptionalRow(entity, {
				orderBy: [ascending(column(entity, "id"))],
				where: and(
					entityId(entity, input.entityId),
					or(
						...builtinMediaEntitySchemaSlugs.map((slug) =>
							entitySchemaPredicate(entity, slug, input.reference),
						),
					),
				),
				selection: {
					...syncedEntityIdentitySelection(entity),
					pages: mediaNumberField(entity, "pages"),
					volumes: mediaNumberField(entity, "volumes"),
					episodes: mediaNumberField(entity, "episodes"),
					chapters: mediaNumberField(entity, "chapters"),
					runtime: selectedField(titleMinutes(entity), Schema.NullOr(Schema.Finite)),
					...mediaProgressSelection(lifecycle),
					timeSpent: selectedField(lifecycle.timeSpent, Schema.NullOr(Schema.Finite)),
					latestActivityAt: selectedField(
						lifecycle.latestSignal.occurredAt,
						Schema.NullOr(IsoTimestamp),
					),
					platformReleases: selectedField(
						propertyJson(entity, "platformReleases"),
						PlatformReleaseListSchema,
					),
					state: selectedField(
						conditional(
							entitySchemaIs(entity, "show"),
							showState,
							conditional(entitySchemaIs(entity, "podcast"), podcastState, lifecycle.state),
						),
						EpisodicLifecycleStateSchema,
					),
				},
				include: {
					showNextUp: episodicNextUpInclude(
						showEpisodicKindConfig,
						entity,
						nextUpSelection(showEpisodicKindConfig, entity),
						"logShowNextUp",
					),
					podcastNextUp: episodicNextUpInclude(
						podcastEpisodicKindConfig,
						entity,
						nextUpSelection(podcastEpisodicKindConfig, entity),
						"logPodcastNextUp",
					),
					seasons: selectedInclude(season, {
						limit: 1,
						joins: [
							join(
								"inner",
								seasonRelationship,
								eq(column(seasonRelationship, "targetEntityId"), column(season, "id")),
							),
						],
						selection: {
							id: selectedField(column(season, "id"), EntityId),
							name: selectedField(column(season, "name"), Schema.String),
							seasonNumber: selectedField(propertyNumber(season, "seasonNumber"), Schema.Finite),
						},
						orderBy: [
							ascending(
								conditional(
									eq(propertyNumber(season, "seasonNumber"), literal(0)),
									literal(1),
									literal(0),
								),
							),
							ascending(propertyNumber(season, "seasonNumber")),
							ascending(column(season, "id")),
						],
						where: and(
							entitySchemaIs(season, "show-season"),
							sameSchemaOwner(season, "entitySchemaPluginId", entity),
							eq(column(seasonRelationship, "sourceEntityId"), column(entity, "id")),
							relationshipSchemaPredicate(
								seasonRelationship,
								showEpisodicKindConfig.parentSeasonRelationshipSlug,
								input.reference,
							),
						),
					}),
				},
			}),
		},
	});
};
export type MediaActivityLogContext = NonNullable<
	Recipe.Success<ReturnType<typeof mediaActivityLogContextRecipe>>
>;
export const showSeasonChoicesRecipe = (input: { readonly reference: PluginIdentityReference }) => {
	const inputParameters = parameters({
		fields: {
			entityId: {
				type: "string",
				validation: { required: true },
				description: "Entity Id for this selection",
				label: catalogMessage("query-parameter.entity"),
			},
		},
	});
	const season = table("entity", "logSeasonChoice");
	const relationship = table("relationship", "logSeasonChoiceRelationship");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ seasons }) => Result.succeed(seasons),
		queries: {
			seasons: selectedRows(season, {
				limit: 100,
				orderBy: [
					ascending(propertyNumber(season, "seasonNumber")),
					ascending(column(season, "id")),
				],
				joins: [
					join(
						"inner",
						relationship,
						eq(column(relationship, "targetEntityId"), column(season, "id")),
					),
				],
				selection: {
					id: selectedField(column(season, "id"), EntityId),
					name: selectedField(column(season, "name"), Schema.String),
					seasonNumber: selectedField(propertyNumber(season, "seasonNumber"), Schema.Finite),
				},
				where: and(
					entitySchemaPredicate(season, "show-season", input.reference),
					relationshipSchemaPredicate(relationship, "show-to-show-season", input.reference),
					eq(column(relationship, "sourceEntityId"), inputParameters.value("entityId")),
				),
			}),
		},
	});
};
/** The season number of a show episode, or null when the episode is not visible. */
export const showEpisodeSeasonRecipe = (() => {
	const args = parameters({
		fields: {
			episodeEntityId: {
				type: "string",
				description: "Episode to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.episode"),
			},
		},
	});
	const input = { episodeEntityId: args.value("episodeEntityId") };
	const episode = table("entity", "seasonProbeEpisode");
	return defineRecipe({
		parameters: args.schema,
		map: ({ season }) => Result.succeed(season?.seasonNumber ?? null),
		queries: {
			season: selectedOptionalRow(episode, {
				orderBy: [ascending(column(episode, "id"))],
				where: and(
					entityId(episode, input.episodeEntityId),
					entitySchemaIs(episode, "show-episode"),
				),
				selection: {
					seasonNumber: selectedField(propertyNumber(episode, "seasonNumber"), NextUpSeasonNumber),
				},
			}),
		},
	});
})();
/** One page of a show season's episodes, specials and unaired included, in episode order with their display state. */
export const showSeasonEpisodeChoicesRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			showEntityId: {
				type: "string",
				description: "Show to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.show"),
			},
			seasonNumber: {
				type: "integer",
				validation: { required: true },
				description: "Season number to read",
				label: catalogMessage("query-parameter.season"),
			},
		},
	});
	const input = {
		reference: structural.reference,
		showEntityId: args.value("showEntityId"),
		seasonNumber: args.value("seasonNumber"),
	};
	const episode = table("entity", "choiceEpisode");
	const show = table("entity", "choiceShow");
	const scope = episodicEpisodeQuery(showEpisodicKindConfig, show, episode, "choice", "any", "all");
	return defineRecipe({
		parameters: args.schema,
		map: ({ episodes }) => Result.succeed(episodes),
		queries: {
			episodes: selectedRows(episode, {
				limit: 100,
				joins: [...scope.joins, join("inner", show, entityId(show, input.showEntityId))],
				orderBy: [
					ascending(propertyNumber(episode, "episodeNumber")),
					ascending(column(episode, "id")),
				],
				where: and(
					scope.where,
					entitySchemaPredicate(show, "show", input.reference),
					eq(propertyNumber(episode, "seasonNumber"), input.seasonNumber),
				),
				selection: {
					runtime: mediaNumberField(episode, "runtime"),
					id: selectedField(column(episode, "id"), EntityId),
					name: selectedField(column(episode, "name"), Schema.String),
					...currentCycleEpisodeProgressSelection(episode, show, "choiceProgress"),
					episodeNumber: selectedField(propertyNumber(episode, "episodeNumber"), Schema.Finite),
					publishDate: selectedField(
						propertyText(episode, "publishDate"),
						Schema.NullOr(Schema.String),
					),
					state: selectedField(
						episodeDisplayStateExpression(episode, show, "choiceState"),
						EpisodeLifecycleStateSchema,
					),
				},
			}),
		},
	});
};
export type ShowSeasonEpisodeChoices = Recipe.Success<
	ReturnType<typeof showSeasonEpisodeChoicesRecipe>
>;
/**
 * One page of the regular, aired episodes positioned before the selected one that are not yet
 * complete, earliest first. Specials and the selected episode itself never appear; an unknown selected episode yields
 * nothing.
 */
export const episodicEarlierUnwatchedRecipe = (structural: {
	readonly config: EpisodicKindConfig;
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			parentEntityId: {
				type: "string",
				description: "Title to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.title"),
			},
			episodeEntityId: {
				type: "string",
				validation: { required: true },
				description: "Selected episode to read",
				label: catalogMessage("query-parameter.episode"),
			},
		},
	});
	const input = {
		reference: structural.reference,
		parentEntityId: args.value("parentEntityId"),
		episodeEntityId: args.value("episodeEntityId"),
	};
	const config = structural.config;
	const episode = table("entity", "earlierEpisode");
	const parent = table("entity", "earlierParent");
	const anchor = table("entity", "earlierAnchor");
	const scope = episodicEpisodeQuery(config, parent, episode, "earlier");
	const anchorScope = episodicEpisodeQuery(config, parent, anchor, "earlierAnchor", "any", "all");
	const anchorAt = (index: number) => {
		const select = anchorScope.position[index];
		if (select === undefined) {
			throw new Error("Anchor position is incomplete");
		}
		return first(anchor, {
			select,
			joins: anchorScope.joins,
			orderBy: [ascending(column(anchor, "id"))],
			where: and(anchorScope.where, entityId(anchor, input.episodeEntityId)),
		});
	};
	const isBefore = (index: number): Predicate => {
		const position = scope.position[index];
		if (position === undefined) {
			throw new Error("Episode position is incomplete");
		}
		return index === scope.position.length - 1
			? lt(position, anchorAt(index))
			: or(lt(position, anchorAt(index)), and(eq(position, anchorAt(index)), isBefore(index + 1)));
	};
	return defineRecipe({
		parameters: args.schema,
		map: ({ episodes }) =>
			Result.succeed({
				items: episodes.items,
				hasMore: episodes.pageInfo.hasMore,
				nextCursor: episodes.pageInfo.nextCursor,
			}),
		queries: {
			episodes: selectedRows(episode, {
				limit: 100,
				joins: [...scope.joins, join("inner", parent, entityId(parent, input.parentEntityId))],
				orderBy: [
					...scope.position.map((expression) => ascending(expression)),
					ascending(column(episode, "id")),
				],
				where: and(
					scope.where,
					entitySchemaPredicate(parent, config.parentSchemaSlug, input.reference),
					isBefore(0),
					neq(episodeDisplayStateExpression(episode, parent, "earlierState"), literal("complete")),
				),
				selection: {
					id: selectedField(column(episode, "id"), EntityId),
					name: selectedField(column(episode, "name"), Schema.String),
					episodeNumber: selectedField(propertyNumber(episode, "episodeNumber"), Schema.Finite),
					seasonNumber: selectedField(
						config.kind === "show" ? propertyNumber(episode, "seasonNumber") : literal(null),
						NextUpSeasonNumber,
					),
				},
			}),
		},
	});
};

/** One page of a season's aired episodes that are not yet complete, earliest first. */
export const seasonUnwatchedRecipe = (structural: {
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			parentEntityId: {
				type: "string",
				description: "Show to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.show"),
			},
			seasonEntityId: {
				type: "string",
				description: "Season to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.season"),
			},
		},
	});
	const show = table("entity", "seasonUnwatchedShow");
	const episode = table("entity", "seasonUnwatchedEpisode");
	const scope = episodicEpisodeQuery(
		showEpisodicKindConfig,
		show,
		episode,
		"seasonUnwatched",
		"aired",
		"all",
	);
	if (scope.season === null) {
		throw new Error("Shows have seasons");
	}
	return defineRecipe({
		parameters: args.schema,
		map: ({ episodes }) => Result.succeed(episodes),
		queries: {
			episodes: selectedRows(episode, {
				limit: 100,
				selection: { id: selectedField(column(episode, "id"), EntityId) },
				joins: [...scope.joins, join("inner", show, entityId(show, args.value("parentEntityId")))],
				orderBy: [
					ascending(propertyNumber(episode, "episodeNumber")),
					ascending(column(episode, "id")),
				],
				where: and(
					scope.where,
					entityId(scope.season, args.value("seasonEntityId")),
					entitySchemaPredicate(
						show,
						showEpisodicKindConfig.parentSchemaSlug,
						structural.reference,
					),
					neq(
						episodeDisplayStateExpression(episode, show, "seasonUnwatchedState"),
						literal("complete"),
					),
				),
			}),
		},
	});
};

/**
 * What the last of the given episodes in play order ends: the title, and for a show the season it
 * belongs to.
 */
export const episodicLastEpisodeRecipe = (structural: {
	readonly config: EpisodicKindConfig;
	readonly reference: PluginIdentityReference;
}) => {
	const args = parameters({
		fields: {
			parentEntityId: {
				type: "string",
				description: "Title to read",
				validation: { required: true },
				label: catalogMessage("query-parameter.title"),
			},
			episodeEntityIds: {
				type: "array",
				validation: { required: true },
				description: "Selected episodes to read",
				label: catalogMessage("query-parameter.episodes"),
				items: {
					type: "string",
					description: "Selected ID",
					label: catalogMessage("query-parameter.id"),
				},
			},
		},
	});
	const { config, reference } = structural;
	const episode = table("entity", "lastEpisode");
	const parent = table("entity", "lastParent");
	const scope = episodicEpisodeQuery(config, parent, episode, "last", "any");
	const descendingPosition = [
		...scope.position.map((expression) => descending(expression)),
		descending(column(episode, "id")),
	];
	const inTitle = and(
		scope.where,
		entitySchemaPredicate(parent, config.parentSchemaSlug, reference),
	);
	const joins = [
		...scope.joins,
		join("inner", parent, entityId(parent, args.value("parentEntityId"))),
	];
	const later = table("entity", "laterEpisode");
	const laterScope = episodicEpisodeQuery(config, parent, later, "later", "any");
	const finishedSeason =
		scope.season === null || laterScope.season === null
			? literal(null)
			: conditional(
					exists(later, {
						joins: laterScope.joins,
						where: and(
							laterScope.where,
							eq(column(laterScope.season, "id"), column(scope.season, "id")),
							gt(propertyNumber(later, "episodeNumber"), propertyNumber(episode, "episodeNumber")),
						),
					}),
					literal(null),
					column(scope.season, "id"),
				);
	return defineRecipe({
		parameters: args.schema,
		map: ({ title, logged }) => {
			const [last] = logged.items;
			return Result.succeed({
				seasonId: last?.seasonId ?? null,
				endsTitle: last !== undefined && title.items[0]?.id === last.id,
			});
		},
		queries: {
			title: selectedRows(episode, {
				joins,
				limit: 1,
				where: inTitle,
				orderBy: descendingPosition,
				selection: { id: selectedField(column(episode, "id"), EntityId) },
			}),
			logged: selectedRows(episode, {
				joins,
				limit: 1,
				orderBy: descendingPosition,
				where: and(inTitle, inArray(column(episode, "id"), args.list("episodeEntityIds"))),
				selection: {
					id: selectedField(column(episode, "id"), EntityId),
					seasonId: selectedField(finishedSeason, Schema.NullOr(EntityId)),
				},
			}),
		},
	});
};

export type EpisodicEarlierUnwatched = Recipe.Success<
	ReturnType<typeof episodicEarlierUnwatchedRecipe>
>;
