import { type ChangeSet, existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { DateTime, Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	isNotNull,
	literal,
	MAX_PAGE_ROWS,
	parameters,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "../shared/messages.generated";

/** The most links one run writes; a run always writes every link of a muscle or equipment item. */
export const LINKS_PER_RUN = 1000;

type LibraryEntity = {
	readonly name: string;
	readonly externalId: string;
	readonly properties: NonNullable<ChangeSet["globalEntities"]>[number]["properties"];
};

/** Adds the entries the server does not have yet. Ones it has keep what their provider last said. */
export const libraryEntities = Effect.fn(function* (
	entitySchemaSlug: string,
	entries: readonly LibraryEntity[],
) {
	const populatedAt = DateTime.formatIso(yield* DateTime.now);
	return {
		globalEntities: entries.map(({ name, externalId, properties }) => ({
			name,
			externalId,
			properties,
			populatedAt,
			entitySchemaSlug,
		})),
	} satisfies ChangeSet;
});

const libraryIdParameters = parameters({
	fields: {
		entitySchemaSlug: {
			type: "string",
			validation: { required: true },
			label: catalogMessage("query-parameter.id"),
			description: "Schema of the provider's entries",
		},
	},
});

/** The server's own entries of one schema, which every account shares. */
export const libraryIdsRecipe = (() => {
	const entity = table("entity", "libraryEntry");
	return defineRecipe({
		parameters: libraryIdParameters.schema,
		map: ({ entries }) => Result.succeed(entries),
		queries: {
			entries: selectedRows(entity, {
				limit: MAX_PAGE_ROWS,
				orderBy: [ascending(column(entity, "id"))],
				selection: {
					id: selectedField(column(entity, "id"), EntityId),
					externalId: selectedField(column(entity, "externalId"), Schema.String),
				},
				where: and(
					isNotNull(column(entity, "externalId")),
					eq(column(entity, "ownership"), literal("global")),
					schemaOwnerPredicate(entity, "entitySchemaPluginId", { kind: "self" }),
					eq(column(entity, "entitySchemaSlug"), libraryIdParameters.value("entitySchemaSlug")),
				),
			}),
		},
	});
})();

export type LibraryLinks = {
	readonly targetId: EntityId;
	readonly relationshipSchemaSlug: string;
	readonly links: readonly {
		readonly sourceId: EntityId;
		readonly properties: Readonly<Record<string, string>>;
	}[];
};

/** Splits link groups into runs that each stay within `limit` links. */
export const linkRuns = (groups: readonly LibraryLinks[], limit = LINKS_PER_RUN) => {
	const runs: LibraryLinks[][] = [];
	let size = limit;
	for (const group of groups) {
		const run = runs.at(-1);
		if (run === undefined || size + group.links.length > limit) {
			runs.push([group]);
			size = group.links.length;
		} else {
			run.push(group);
			size += group.links.length;
		}
	}
	return runs;
};

export const libraryLinkChanges = (groups: readonly LibraryLinks[]): ChangeSet => ({
	globalRelationships: groups.map(({ links, targetId, relationshipSchemaSlug }) => {
		const target = existingEntity(targetId);
		return {
			relationshipSchemaSlug,
			selector: { anchor: target, type: "anchored", direction: "incoming" },
			relationships: links.map(({ sourceId, properties }) => ({
				target,
				properties,
				source: existingEntity(sourceId),
			})),
		};
	}),
});
