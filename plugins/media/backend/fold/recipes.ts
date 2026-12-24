import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	castJson,
	castText,
	column,
	conditional,
	count,
	defineRecipe,
	descending,
	eq,
	foldEventImageSelection,
	foldEventSubjectSelection,
	foldSubjectEventPredicate,
	gte,
	inArray,
	join,
	jsonPath,
	literal,
	lte,
	neq,
	not,
	parameters,
	propertyText,
	selectedField,
	selectedInclude,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { RelationshipId } from "@ryot-io/plugin-kit/schema";

import { libraryLinkJoin } from "../../shared/entity-selections";
import {
	currentCycleEpisodeState,
	episodicEpisodeQuery,
	type EpisodicKindConfig,
	mediaEventOrderDescending,
	podcastEpisodicKindConfig,
	showEpisodicKindConfig,
} from "../../shared/lifecycle-expressions";
import { mediaFoldEvents, mediaFolds } from "../../shared/media-schema-slugs";
import { catalogMessage } from "../../shared/messages.generated";
import { ProgressCompletion } from "./events";

export const pageSize = 100;
const subjectsParameter = {
	type: "array",
	validation: { required: true },
	description: "Subjects of the fold run",
	label: catalogMessage("query-parameter.entities"),
	items: {
		type: "string",
		description: "Subject Entity Id",
		label: catalogMessage("query-parameter.entity"),
	},
} as const;

/** The fold run's subjects, and how many fold events each of `replaying` has. */
export const mediaFoldSubjectsRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			subjectEntityIds: subjectsParameter,
			replaying: { ...subjectsParameter, description: "Subjects whose events to count" },
		},
	});
	const subject = table("entity", "foldSubject");
	const event = table("event", "foldSubjectEvent");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ subjects }) => Result.succeed(subjects.items),
		queries: {
			subjects: selectedRows(subject, {
				limit: pageSize,
				orderBy: [ascending(column(subject, "id"))],
				where: inArray(column(subject, "id"), inputParameters.list("subjectEntityIds")),
				selection: {
					id: selectedField(column(subject, "id"), Schema.String),
					entitySchemaSlug: selectedField(column(subject, "entitySchemaSlug"), Schema.String),
					productionStatus: selectedField(
						propertyText(subject, "productionStatus"),
						Schema.NullOr(Schema.String),
					),
					events: selectedField(
						conditional(
							inArray(column(subject, "id"), inputParameters.list("replaying")),
							count(event, {
								where: foldSubjectEventPredicate(event, {
									folds: mediaFolds,
									events: mediaFoldEvents,
									subjects: [column(subject, "id")],
								}),
							}),
							literal(0),
						),
						Schema.Int,
					),
				},
			}),
		},
	});
})();

const sourceRun = (event: ReturnType<typeof table>) =>
	castText(jsonPath(column(event, "properties"), "sourceRun"));

const listed = (label: Parameters<typeof catalogMessage>[0], description: string) => ({
	description,
	type: "array" as const,
	label: catalogMessage(label),
	items: { description, type: "string" as const, label: catalogMessage("query-parameter.id") },
});

/**
 * The subjects' fold events with the subjects each belongs to and the completion each one's projection
 * records, each set parameter adding one condition, in pages of up to 100.
 */
export const mediaFoldEventsRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			subjectEntityIds: subjectsParameter,
			excluded: listed("query-parameter.events", "Events to leave out"),
			slugs: listed("query-parameter.event-schemas", "Event schemas to read"),
			runs: listed("query-parameter.source-runs", "Source runs the events came from"),
			from: {
				type: "datetime",
				description: "Earliest occurrence to read",
				label: catalogMessage("query-parameter.from"),
			},
			until: {
				type: "datetime",
				description: "Latest occurrence to read",
				label: catalogMessage("query-parameter.until"),
			},
			entityId: {
				type: "string",
				description: "Entity whose events to read",
				label: catalogMessage("query-parameter.entity"),
			},
		},
	});
	const event = table("event", "foldEvent");
	const entity = table("entity", "foldEventEntity");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ events }) => Result.succeed(events),
		queries: {
			events: selectedRows(event, {
				limit: pageSize,
				orderBy: [ascending(column(event, "id"))],
				joins: [join("inner", entity, eq(column(entity, "id"), column(event, "entityId")))],
				selection: {
					...foldEventImageSelection(event, entity),
					...foldEventSubjectSelection(event, mediaFolds),
					completion: selectedField(
						castJson(jsonPath(column(event, "projection"), "completion")),
						Schema.NullOr(ProgressCompletion),
					),
				},
				where: and(
					foldSubjectEventPredicate(event, {
						folds: mediaFolds,
						events: mediaFoldEvents,
						subjects: inputParameters.list("subjectEntityIds"),
					}),
					inputParameters.whenSet(
						"slugs",
						inArray(column(event, "eventSchemaSlug"), inputParameters.list("slugs")),
					),
					inputParameters.whenSet(
						"entityId",
						eq(column(event, "entityId"), inputParameters.value("entityId")),
					),
					inputParameters.whenSet(
						"from",
						gte(column(event, "occurredAt"), inputParameters.value("from")),
					),
					inputParameters.whenSet(
						"until",
						lte(column(event, "occurredAt"), inputParameters.value("until")),
					),
					inputParameters.whenSet("runs", inArray(sourceRun(event), inputParameters.list("runs"))),
					inputParameters.whenSet(
						"excluded",
						not(inArray(column(event, "id"), inputParameters.list("excluded"))),
					),
				),
			}),
		},
	});
})();

const subjectParameter = {
	type: "string",
	validation: { required: true },
	label: catalogMessage("query-parameter.entity"),
	description: "Subject Entity Id for this selection",
} as const;

/** The subject's last episode completion in history order, other than `excluded`. */
export const mediaFoldLatestEpisodeCompletionRecipe = (() => {
	const inputParameters = parameters({
		fields: {
			subjectEntityId: subjectParameter,
			excluded: listed("query-parameter.events", "Events to leave out"),
		},
	});
	const event = table("event", "foldLatestCompletion");
	const entity = table("entity", "foldLatestCompletionEntity");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ completions }) => Result.succeed(completions.items[0]),
		queries: {
			completions: selectedRows(event, {
				limit: 1,
				selection: foldEventImageSelection(event, entity),
				orderBy: [...mediaEventOrderDescending(event), descending(column(event, "id"))],
				joins: [join("inner", entity, eq(column(entity, "id"), column(event, "entityId")))],
				where: and(
					foldSubjectEventPredicate(event, {
						folds: mediaFolds,
						events: mediaFoldEvents,
						subjects: [inputParameters.value("subjectEntityId")],
					}),
					eq(column(event, "eventSchemaSlug"), literal("complete")),
					neq(column(event, "entityId"), inputParameters.value("subjectEntityId")),
					inputParameters.whenSet(
						"excluded",
						not(inArray(column(event, "id"), inputParameters.list("excluded"))),
					),
				),
			}),
		},
	});
})();

const episodicRecipes = (config: EpisodicKindConfig) => {
	const inventoryParameters = parameters({ fields: { subjectEntityId: subjectParameter } });
	const inventoriesParameters = parameters({ fields: { subjectEntityIds: subjectsParameter } });
	const inventoryParent = table("entity", "foldInventoryParent");
	const inventoryEpisode = table("entity", "foldInventoryEpisode");
	const inventoryScope = episodicEpisodeQuery(
		config,
		inventoryParent,
		inventoryEpisode,
		"foldInventory",
	);
	const uncoveredParameters = parameters({
		fields: {
			subjectEntityId: subjectParameter,
			excluded: listed("query-parameter.episodes", "Episodes to leave out"),
		},
	});
	const uncoveredParent = table("entity", "foldUncoveredParent");
	const uncoveredEpisode = table("entity", "foldUncoveredEpisode");
	const uncoveredScope = episodicEpisodeQuery(
		config,
		uncoveredParent,
		uncoveredEpisode,
		"foldUncovered",
	);
	return {
		config,
		inventory: defineRecipe({
			parameters: inventoryParameters.schema,
			map: ({ episodes }) => Result.succeed(episodes),
			queries: {
				episodes: selectedRows(inventoryEpisode, {
					limit: pageSize,
					where: inventoryScope.where,
					orderBy: [ascending(column(inventoryEpisode, "id"))],
					selection: { id: selectedField(column(inventoryEpisode, "id"), Schema.String) },
					joins: [
						join(
							"inner",
							inventoryParent,
							eq(column(inventoryParent, "id"), inventoryParameters.value("subjectEntityId")),
						),
						...inventoryScope.joins,
					],
				}),
			},
		}),
		/** The subjects, each with its first 100 required episodes and whether it has more. */
		inventories: defineRecipe({
			parameters: inventoriesParameters.schema,
			map: ({ inventories }) => Result.succeed(inventories.items),
			queries: {
				inventories: selectedRows(inventoryParent, {
					limit: pageSize,
					orderBy: [ascending(column(inventoryParent, "id"))],
					selection: { id: selectedField(column(inventoryParent, "id"), Schema.String) },
					where: inArray(
						column(inventoryParent, "id"),
						inventoriesParameters.list("subjectEntityIds"),
					),
					include: {
						episodes: selectedInclude(inventoryEpisode, {
							limit: pageSize,
							joins: inventoryScope.joins,
							where: inventoryScope.where,
							orderBy: [ascending(column(inventoryEpisode, "id"))],
							selection: { id: selectedField(column(inventoryEpisode, "id"), Schema.String) },
						}),
					},
				}),
			},
		}),
		/** One required episode of the subject, other than `excluded`, that its current cycle has not completed. */
		uncovered: defineRecipe({
			parameters: uncoveredParameters.schema,
			map: ({ episodes }) => Result.succeed(episodes.items.length > 0),
			queries: {
				episodes: selectedRows(uncoveredEpisode, {
					limit: 1,
					orderBy: [ascending(column(uncoveredEpisode, "id"))],
					selection: { id: selectedField(column(uncoveredEpisode, "id"), Schema.String) },
					joins: [
						join(
							"inner",
							uncoveredParent,
							eq(column(uncoveredParent, "id"), uncoveredParameters.value("subjectEntityId")),
						),
						...uncoveredScope.joins,
					],
					where: and(
						uncoveredScope.where,
						not(
							eq(
								currentCycleEpisodeState(uncoveredEpisode, uncoveredParent, "foldUncoveredCurrent"),
								literal("complete"),
							),
						),
						uncoveredParameters.whenSet(
							"excluded",
							not(inArray(column(uncoveredEpisode, "id"), uncoveredParameters.list("excluded"))),
						),
					),
				}),
			},
		}),
	};
};

export const mediaFoldEpisodicRecipes = [showEpisodicKindConfig, podcastEpisodicKindConfig].map(
	episodicRecipes,
);

/** The subjects' links into the user's media library, in pages of up to 100. */
export const mediaFoldLibraryLinksRecipe = (() => {
	const inputParameters = parameters({ fields: { subjectEntityIds: subjectsParameter } });
	const subject = table("entity", "foldLibrarySubject");
	const library = libraryLinkJoin(subject, "foldLibraryLink", "in-media-library");
	return defineRecipe({
		parameters: inputParameters.schema,
		map: ({ links }) => Result.succeed(links),
		queries: {
			links: selectedRows(subject, {
				limit: pageSize,
				joins: [library.join],
				orderBy: [ascending(column(library.link, "id"))],
				where: inArray(column(subject, "id"), inputParameters.list("subjectEntityIds")),
				selection: {
					id: selectedField(column(library.link, "id"), RelationshipId),
					subjectEntityId: selectedField(column(subject, "id"), Schema.String),
				},
			}),
		},
	});
})();
