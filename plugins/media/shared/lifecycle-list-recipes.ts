import { Result, Schema } from "@ryot-app/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	countAll,
	defineRecipe,
	descending,
	entitySchemaPredicate,
	eq,
	inArray,
	isNotNull,
	IsoDateString,
	latestEventField,
	literal,
	parameters,
	propertyJson,
	propertyNumber,
	type Recipe,
	schemaOwnerPredicate,
	selectedAggregate,
	selectedField,
	selectedInclude,
	selectedRows,
	table,
} from "@ryot-app/plugin-kit/ryotql";
import type { AuthoredAppSchema, PluginIdentityReference } from "@ryot-app/plugin-kit/schema";

import { MediaPosition } from "./consumption";
import { mediaPresentationImageSelection } from "./entity-presentations";
import {
	libraryLinkExists,
	libraryLinkJoin,
	syncedEntityIdentitySelection,
	type Table,
} from "./entity-selections";
import { episodicEpisodeSelection } from "./episodic-recipes";
import { joinedLibraryLink, librarySummary } from "./library-summary";
import {
	type EpisodicKindConfig,
	EpisodicLifecycleStateSchema,
	eventSlugIsOneOf,
	mediaLifecycleExpressions,
	MediaLifecycleStateSchema,
	podcastEpisodicKindConfig,
	type ScalarExpression,
	showEpisodicKindConfig,
} from "./lifecycle-expressions";
import { builtinMediaEntitySchemaSlugs, flatMediaSchemaSlugs } from "./media-schema-slugs";
import { catalogMessage } from "./messages.generated";

const listedMediaSelection = (entity: Table) => ({
	...syncedEntityIdentitySelection(entity),
	...mediaPresentationImageSelection(entity),
});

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
			entityId: {
				type: "string",
				description: "entityId for this selection",
				label: catalogMessage("query-parameter.entity"),
			},
			mediaTypes: {
				type: "enum-array",
				label: catalogMessage("query-parameter.media-types"),
				description: "Restrict the library to these media types",
				choices: {
					kind: "static",
					values: builtinMediaEntitySchemaSlugs.map((value) => ({ value })),
				},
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
	const entity = table("entity", "entity");
	const library = libraryLinkJoin(entity, "listLibrary", "in-media-library");
	const summary = librarySummary(joinedLibraryLink(library.link), {
		entity,
		kind: input.config,
		alias: "listSummary",
	});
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
			items: selectedRows(entity, {
				limit: 100,
				joins: [library.join],
				orderBy: [descending(summary.lastActivityAt), descending(column(entity, "id"))],
				selection: {
					...listedMediaSelection(entity),
					state: selectedField(summary.lifecycleState, EpisodicLifecycleStateSchema),
					latestActivityAt: selectedField(summary.lastActivityAt, Schema.NullOr(IsoDateString)),
				},
				where: and(
					entitySchemaPredicate(entity, input.config.parentSchemaSlug, input.reference),
					inArray(summary.lifecycleState, inputParameters.list("states")),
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
						where: eq(column(nextEpisode, "id"), summary.nextUpEpisodeId),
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
			mediaTypes: {
				type: "enum-array",
				label: catalogMessage("query-parameter.media-types"),
				description: "Restrict the library to these media types",
				choices: {
					kind: "static",
					values: builtinMediaEntitySchemaSlugs.map((value) => ({ value })),
				},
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
	const entity = table("entity", "entity");
	const library = libraryLinkJoin(entity, "listLibrary", "in-media-library");
	const summary = librarySummary(joinedLibraryLink(library.link), {
		entity,
		kind: "flat",
		alias: "listSummary",
	});
	const lifecycle = mediaLifecycleExpressions(entity, "listLifecycle");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ items }) => Result.succeed(items),
		queries: {
			items: selectedRows(entity, {
				limit: 100,
				joins: [library.join],
				orderBy: [descending(summary.lastActivityAt), descending(column(entity, "id"))],
				where: and(
					schemaOwnerPredicate(entity, "entitySchemaPluginId", input.reference),
					isOneOf(column(entity, "entitySchemaSlug"), flatMediaSchemaSlugs),
					inArray(summary.lifecycleState, inputParameters.list("states")),
					inputParameters.whenSet(
						"mediaTypes",
						inArray(column(entity, "entitySchemaSlug"), inputParameters.list("mediaTypes")),
					),
				),
				selection: {
					...listedMediaSelection(entity),
					state: selectedField(summary.lifecycleState, MediaLifecycleStateSchema),
					latestActivityAt: selectedField(summary.lastActivityAt, Schema.NullOr(IsoDateString)),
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
		},
	});
};
const lifecycleItems = <Success, const Parameters extends AuthoredAppSchema>(
	recipe: Recipe<Success, Parameters>,
) => {
	const query = recipe.document.queries.items;
	if (query === undefined) {
		throw new Error("Lifecycle recipe is missing its items query");
	}
	return { document: query, decodeResult: (items: unknown) => recipe.decode({ data: { items } }) };
};
