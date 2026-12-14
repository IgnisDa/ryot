import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	countAll,
	countIf,
	dateAdd,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	exists,
	foldBacklogPredicate,
	foldStatusMeasures,
	gte,
	inArray,
	isNotNull,
	isNull,
	IsoDateString,
	join,
	latestEventField,
	literal,
	lte,
	parameters,
	type ProjectionProcessing,
	projectionProcessingState,
	propertyJson,
	propertyNumber,
	type Recipe,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedInclude,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import {
	type AuthoredPropertySchema,
	type PluginIdentityReference,
	staticChoices,
} from "@ryot-io/plugin-kit/schema";

import { MediaPosition } from "./consumption";
import {
	isSuggestible,
	latestCompletionSuggestionsRecipe,
	trendingLatestMediaRecipe,
} from "./discovery-recipes";
import {
	mediaDetailArtworkSelection,
	syncedMediaPresentationSelection,
} from "./entity-presentations";
import { libraryLinkExists, libraryLinkJoin, type Table } from "./entity-selections";
import { episodicEpisodeSelection } from "./episodic-recipes";
import { librarySummary, storedLibraryProjection } from "./library-summary";
import {
	type EpisodicKindConfig,
	EpisodicLifecycleStateSchema,
	eventSlugIsOneOf,
	mediaLifecycleExpressions,
	MediaLifecycleStateSchema,
	podcastEpisodicKindConfig,
	publishDate,
	reportingToday,
	type ScalarExpression,
	showEpisodicKindConfig,
} from "./lifecycle-expressions";
import { builtinMediaEntitySchemaSlugs, flatMediaSchemaSlugs } from "./media-schema-slugs";
import { catalogMessage } from "./messages.generated";

const latestPositionField = (entity: Table, select: (event: Table) => ScalarExpression) => {
	const positionEvent = table("event", "listLatestPosition");
	return latestEventField(positionEvent, {
		select: select(positionEvent),
		where: and(
			eq(column(positionEvent, "entityId"), column(entity, "id")),
			eventSlugIsOneOf(positionEvent, ["progress", "list-state"]),
			isNotNull(propertyNumber(positionEvent, "position", "position")),
		),
	});
};

/** The position number of the latest progress or list-state event that carries one. */
export const latestPosition = (entity: Table) =>
	latestPositionField(entity, (event) => propertyNumber(event, "position", "position"));

const isOneOf = (expression: Parameters<typeof inArray>[0], values: readonly string[]) =>
	inArray(
		expression,
		values.map((value) => literal(value)),
	);

const mediaTypesParameter = {
	type: "enum-array",
	label: catalogMessage("query-parameter.media-types"),
	choices: staticChoices(builtinMediaEntitySchemaSlugs),
	description: "Restrict the library to these media types",
} as const;

/**
 * The user's titles whose stored library summary is in one of `states`, most recent lifecycle activity
 * first. A title lists only once it has folded; until then it has no stored summary.
 */
const storedLibraryList = (
	reference: PluginIdentityReference,
	states: Parameters<typeof inArray>[1],
) => {
	const projection = table("relationshipProjection", "listProjection");
	const link = table("relationship", "listLibrary");
	const entity = table("entity", "entity");
	return {
		entity,
		projection,
		state: column(projection, "filterKey"),
		lastActivityAt: column(projection, "sortKey"),
		summary: librarySummary(storedLibraryProjection(projection)),
		orderBy: [
			descending(column(projection, "sortKey")),
			descending(column(projection, "subjectEntityId")),
		],
		joins: [
			join("inner", link, eq(column(link, "id"), column(projection, "relationshipId"))),
			join("inner", entity, eq(column(entity, "id"), column(projection, "subjectEntityId"))),
		],
		where: and(
			schemaOwnerPredicate(projection, "relationshipSchemaPluginId", reference),
			eq(column(projection, "relationshipSchemaSlug"), literal("in-media-library")),
			inArray(column(projection, "filterKey"), states),
		),
	};
};

/**
 * In-library shows or podcasts in one of `states`, most recent lifecycle activity first, each with
 * its library summary's next episode. `latestActivityAt` is the latest aggregate lifecycle signal,
 * so for `backlog` it is the backlog event itself.
 */
export const episodicByLifecycleStateRecipe = (input: {
	readonly config: EpisodicKindConfig;
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			mediaTypes: mediaTypesParameter,
			entityId: {
				type: "string",
				description: "entityId for this selection",
				label: catalogMessage("query-parameter.entity"),
			},
			states: {
				type: "enum-array",
				validation: { required: true },
				description: "states for this selection",
				label: catalogMessage("query-parameter.states"),
				choices: {
					kind: "static",
					values: [
						{ value: "untracked" },
						{ value: "backlog" },
						{ value: "in_progress" },
						{ value: "on_hold" },
						{ value: "dropped" },
						{ value: "complete" },
						{ value: "caught_up" },
					],
				},
			},
		},
	});
	const library = storedLibraryList(input.reference, inputParameters.list("states"));
	const { entity } = library;
	const nextEpisode = table("entity", "listNextUp");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ items }) =>
			Result.succeed({
				pageInfo: items.pageInfo,
				items: items.items.map(({ nextUp, ...item }) => ({
					...item,
					nextUp: nextUp.items[0] ?? null,
				})),
			}),
		queries: {
			items: selectedRows(library.projection, {
				limit: 100,
				joins: library.joins,
				orderBy: library.orderBy,
				selection: {
					...syncedMediaPresentationSelection(entity),
					state: selectedField(library.state, EpisodicLifecycleStateSchema),
					latestActivityAt: selectedField(library.lastActivityAt, Schema.NullOr(IsoDateString)),
				},
				where: and(
					library.where,
					entitySchemaPredicate(entity, input.config.parentSchemaSlug, input.reference),
					inputParameters.whenSet(
						"mediaTypes",
						inArray(column(entity, "entitySchemaSlug"), inputParameters.list("mediaTypes")),
					),
					inputParameters.whenSet(
						"entityId",
						eq(column(entity, "id"), inputParameters.value("entityId")),
					),
				),
				include: {
					nextUp: selectedInclude(nextEpisode, {
						limit: 1,
						orderBy: [ascending(column(nextEpisode, "id"))],
						where: eq(column(nextEpisode, "id"), library.summary.nextUpEpisodeId),
						selection: {
							...episodicEpisodeSelection(
								nextEpisode,
								entity,
								"listNextUpState",
								input.config.kind,
							),
							seasonNumber: selectedField(
								input.config.kind === "show"
									? propertyNumber(nextEpisode, "seasonNumber")
									: literal(null),
								Schema.NullOr(Schema.Finite),
							),
						},
					}),
				},
			}),
		},
	});
};
export type EpisodicByLifecycleStateResult = Recipe.Success<
	ReturnType<typeof episodicByLifecycleStateRecipe>
>;
/**
 * In-library flat media of every builtin schema in one of `states`, most recent lifecycle activity
 * first, with the position from the latest progress event or list-state snapshot.
 */
export const flatByLifecycleStateRecipe = (input: {
	readonly reference: PluginIdentityReference;
}) => {
	const inputParameters = parameters({
		fields: {
			mediaTypes: mediaTypesParameter,
			states: {
				type: "enum-array",
				validation: { required: true },
				description: "states for this selection",
				label: catalogMessage("query-parameter.states"),
				choices: {
					kind: "static",
					values: [
						{ value: "untracked" },
						{ value: "backlog" },
						{ value: "in_progress" },
						{ value: "on_hold" },
						{ value: "dropped" },
						{ value: "complete" },
						{ value: "caught_up" },
					],
				},
			},
		},
	});
	const library = storedLibraryList(input.reference, inputParameters.list("states"));
	const { entity } = library;
	const lifecycle = mediaLifecycleExpressions(entity, "listLifecycle");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ items }) => Result.succeed(items),
		queries: {
			items: selectedRows(library.projection, {
				limit: 100,
				joins: library.joins,
				orderBy: library.orderBy,
				where: and(
					library.where,
					schemaOwnerPredicate(entity, "entitySchemaPluginId", input.reference),
					isOneOf(column(entity, "entitySchemaSlug"), flatMediaSchemaSlugs),
					inputParameters.whenSet(
						"mediaTypes",
						inArray(column(entity, "entitySchemaSlug"), inputParameters.list("mediaTypes")),
					),
				),
				selection: {
					...syncedMediaPresentationSelection(entity),
					state: selectedField(library.state, MediaLifecycleStateSchema),
					latestActivityAt: selectedField(library.lastActivityAt, Schema.NullOr(IsoDateString)),
					progressPercent: selectedField(lifecycle.progressPercent, Schema.NullOr(Schema.Finite)),
					position: selectedField(
						latestPositionField(entity, (event) => propertyJson(event, "position")),
						Schema.NullOr(MediaPosition),
					),
				},
			}),
		},
	});
};
export type FlatByLifecycleStateResult = Recipe.Success<
	ReturnType<typeof flatByLifecycleStateRecipe>
>;
/** How many builtin media entities are in the library; the `media-library` entity is not one. */
export const libraryMediaCountRecipe = (reference: PluginIdentityReference) => {
	const entity = table("entity", "entity");
	return defineRecipe({
		map: ({ library }) => Result.succeed(library.count),
		queries: {
			library: selectedAggregate(entity, {
				measures: { count: countAll },
				where: and(
					schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
					isOneOf(column(entity, "entitySchemaSlug"), builtinMediaEntitySchemaSlugs),
					libraryLinkExists(entity, "countLibrary", "in-media-library"),
				),
			}),
		},
	});
};
/**
 * The titles a library list cannot show yet: builtin titles whose library link has no stored summary
 * while their fold is pending or failed, and the plugin's unfinished rebuild, which stands for titles
 * it has not reached.
 */
const unlistedLibraryTitles = (reference: PluginIdentityReference) => {
	const mediaTypes = parameters({ fields: { mediaTypes: mediaTypesParameter } });
	const backlog = table("foldBacklog", "unlistedBacklog");
	const title = table("entity", "unlistedTitle");
	const library = libraryLinkJoin(title, "unlistedLibrary", "in-media-library");
	const stored = table("relationshipProjection", "unlistedProjection");
	return selectedAggregate(backlog, {
		measures: {
			...foldStatusMeasures(backlog),
			rebuilds: countIf(isNull(column(backlog, "entityId"))),
			titles: countIf(isNotNull(column(backlog, "entityId"))),
		},
		where: foldBacklogPredicate(backlog, {
			reference,
			covers: (subject) =>
				subject === undefined
					? and()
					: exists(title, {
							joins: [
								library.join,
								join(
									"left",
									stored,
									eq(column(stored, "relationshipId"), column(library.link, "id")),
								),
							],
							where: and(
								eq(column(title, "id"), subject),
								schemaOwnerPredicate(title, "entitySchemaPluginId", reference),
								isOneOf(column(title, "entitySchemaSlug"), builtinMediaEntitySchemaSlugs),
								mediaTypes.whenSet(
									"mediaTypes",
									inArray(column(title, "entitySchemaSlug"), mediaTypes.list("mediaTypes")),
								),
								isNull(column(stored, "relationshipId")),
							),
						}),
		}),
	});
};

/**
 * `titles` counts the titles waiting on their first fold; while `rebuilding`, a rebuild has not reached
 * every title yet, so more may be missing.
 */
export type LibraryListProcessing = {
	readonly titles: number;
	readonly rebuilding: boolean;
	readonly state: ProjectionProcessing;
};

export const libraryByLifecycleStateRecipe = (reference: PluginIdentityReference) => {
	const flat = flatByLifecycleStateRecipe({ reference });
	const show = episodicByLifecycleStateRecipe({ reference, config: showEpisodicKindConfig });
	const podcast = episodicByLifecycleStateRecipe({ reference, config: podcastEpisodicKindConfig });
	return defineRecipe({
		parameters: show.parameters,
		queries: {
			flat: lifecycleItems(flat),
			show: lifecycleItems(show),
			podcast: lifecycleItems(podcast),
			processing: unlistedLibraryTitles(reference),
		},
		map: ({ processing, ...lists }) =>
			Result.succeed({
				...lists,
				processing: {
					titles: processing.titles ?? 0,
					rebuilding: (processing.rebuilds ?? 0) > 0,
					state: projectionProcessingState(processing),
				} satisfies LibraryListProcessing,
			}),
	});
};
const lifecycleItems = <Success, const Parameters extends AuthoredPropertySchema>(
	recipe: Recipe<Success, Parameters>,
) => {
	const query = recipe.document.queries.items;
	if (query === undefined) {
		throw new Error("Lifecycle recipe is missing its items query");
	}
	return { document: query, decodeResult: (items: unknown) => recipe.decode({ data: { items } }) };
};

export const ongoingTitles = (reference: PluginIdentityReference) => {
	const library = storedLibraryList(reference, [literal("in_progress")]);
	const saved = storedLibraryList(reference, [literal("backlog")]);
	const { entity } = library;
	const completed = storedLibraryList(reference, [literal("complete")]);
	const event = table("event", "resumeEvent");
	const lifecycle = mediaLifecycleExpressions(entity, "ongoingLifecycle");
	const child = table("entity", "upNext");
	const titleFields = {
		image: syncedMediaPresentationSelection(entity).image,
		name: selectedField(column(entity, "name"), Schema.String),
		entityId: selectedField(column(entity, "id"), Schema.String),
		backdrop: mediaDetailArtworkSelection(entity, "cover").backdropPreviewImage,
		schemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
	};
	const titleFilter = and(
		schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
		isOneOf(column(entity, "entitySchemaSlug"), builtinMediaEntitySchemaSlugs),
	);
	const selection = {
		...titleFields,
		progress: selectedField(lifecycle.progressPercent, Schema.NullOr(Schema.Finite)),
		maximum: selectedField(propertyNumber(entity, "pages"), Schema.NullOr(Schema.Finite)),
	};
	const document = defineRecipe({
		queries: {
			saved: selectedRows(saved.projection, {
				limit: 18,
				joins: saved.joins,
				orderBy: saved.orderBy,
				selection: titleFields,
				where: and(saved.where, titleFilter),
			}),
			revisit: selectedRows(completed.projection, {
				limit: 12,
				selection: titleFields,
				joins: completed.joins,
				where: and(completed.where, titleFilter),
				orderBy: [ascending(completed.lastActivityAt), ascending(column(entity, "id"))],
			}),
			discover: selectedRows(entity, {
				limit: 18,
				selection: titleFields,
				orderBy: [descending(publishDate(entity)), ascending(column(entity, "id"))],
				where: and(
					titleFilter,
					isSuggestible(entity, "discoverLibrary"),
					lte(publishDate(entity), reportingToday),
				),
			}),
			upcoming: selectedRows(entity, {
				limit: 12,
				orderBy: [ascending(publishDate(entity)), ascending(column(entity, "id"))],
				selection: { ...titleFields, date: selectedField(publishDate(entity), IsoDateString) },
				where: and(
					titleFilter,
					libraryLinkExists(entity, "journalLibrary", "in-media-library"),
					gte(publishDate(entity), reportingToday),
					lte(publishDate(entity), dateAdd(reportingToday, 7, "day")),
				),
			}),
			recentProgress: selectedRows(event, {
				limit: 24,
				selection,
				joins: [join("inner", entity, eq(column(event, "entityId"), column(entity, "id")))],
				orderBy: [descending(column(event, "occurredAt")), descending(column(event, "id"))],
				where: and(
					schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
					isOneOf(column(entity, "entitySchemaSlug"), flatMediaSchemaSlugs),
					eq(column(event, "eventSchemaSlug"), literal("progress")),
					eq(lifecycle.latestSignal.id, column(event, "id")),
					libraryLinkExists(entity, "resumeLibrary", "in-media-library"),
				),
			}),
			ongoing: selectedRows(library.projection, {
				limit: 24,
				orderBy: library.orderBy,
				joins: [
					...library.joins,
					join("left", child, eq(column(child, "id"), library.summary.nextUpEpisodeId)),
				],
				where: and(
					library.where,
					schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
					isOneOf(column(entity, "entitySchemaSlug"), builtinMediaEntitySchemaSlugs),
				),
				selection: {
					...selection,
					nextId: selectedField(column(child, "id"), Schema.NullOr(Schema.String)),
					nextName: selectedField(column(child, "name"), Schema.NullOr(Schema.String)),
				},
			}),
		},
	}).document;
	const suggestions = latestCompletionSuggestionsRecipe({ reference }).document.queries.items;
	const trending = trendingLatestMediaRecipe({ reference }).document.queries.trending;
	if (suggestions?.output.type !== "rows" || trending?.output.type !== "rows") {
		throw new Error("Discovery recipes must return rows");
	}
	return {
		...document,
		queries: {
			...document.queries,
			trending: { ...trending, output: { ...trending.output, pagination: { limit: 24 } } },
			suggestions: { ...suggestions, output: { ...suggestions.output, pagination: { limit: 18 } } },
		},
	};
};
