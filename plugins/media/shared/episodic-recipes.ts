import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	count,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	exists,
	isNull,
	join,
	literal,
	or,
	propertyNumber,
	propertyText,
	relationshipSchemaPredicate,
	reportingTimeZone,
	schemaOwnerPredicate,
	selectedField,
	selectedInclude,
	selectedOptionalRow,
	type SelectedQuery,
	type SelectedRow,
	selectedRows,
	selectedRowsSource,
	type SelectedSelection,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId, type PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { consumptionRows, consumptionTotalsSelection } from "./consumption-recipes";
import { mediaPresentationImageSelection } from "./entity-presentations";
import { entityId, syncedEntityIdentitySelection, type Table } from "./entity-selections";
import {
	type EpisodicActivityEpisodeSelection,
	episodicEpisodeEventScope,
	episodicEpisodeEventsQuery,
	episodicEpisodeProgressQuery,
	episodicHistorySlugs,
	episodicParentActivitySelection,
	episodicParentEventsQuery,
	episodicSeasonReviewEventsQuery,
	mediaEpisodeHistory,
	mediaSeasonHistory,
	seasonReviewEvent,
} from "./episodic-history";
import {
	episodePositionSelection,
	episodicCountSelection,
	episodicCoverageSelection,
	episodicEpisodeMembership,
	episodicEpisodeSelection,
	episodicScopedCoverageSelection,
	ownedEpisodeCount,
} from "./episodic-selections";
import {
	episodicWatchDayReviewsQuery,
	episodicWatchDaySourcesQuery,
	episodicWatchDaysQuery,
	WATCH_DAY_REVIEW_LIMIT,
	watchDayKey,
} from "./episodic-watch-days";
import { mediaEventHistoryRecipe } from "./history-recipes";
import { librarySummary, ownLibraryLink } from "./library-summary";
import {
	episodicEpisodeCounts,
	episodicEpisodeQuery,
	type EpisodicKindConfig,
	episodicLifecycleExpressions,
	EpisodicLifecycleStateSchema,
	episodicNextUpInclude,
	type ScalarExpression,
} from "./lifecycle-expressions";
import { mediaTotalsUnit } from "./media-activity-profiles";
import {
	compareMediaActivityDescending,
	creditCharacterSelection,
	mediaActivityParentSlugs,
	mediaCollectionActivityEvent,
	mediaCollectionEventsQuery,
	mediaCollectionHistory,
	mediaCompanyRecipe,
	type MediaExtraQueries,
	mediaGenresInclude,
	mediaIsCustom,
	mediaOverviewQueries,
	mediaParentHistory,
	mediaPeopleRecipe,
	mediaSummaryQueries,
	mediaSummaryResult,
	mediaSummarySelection,
} from "./media-recipes";
import {
	mediaDetailLimits,
	mediaEntityParameters,
	mediaEpisodeParameters,
} from "./query-parameters";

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

/** The episodic counterpart of `mediaFlatRecipes`: everything a parent shares above its episodes. */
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
