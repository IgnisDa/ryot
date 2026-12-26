import { type ChangeSet, existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { DateTime, Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	inArray,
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
		externalIds: {
			type: "array",
			validation: { required: true },
			label: catalogMessage("query-parameter.id"),
			description: "The provider's IDs of the entries to read",
			items: {
				type: "string",
				description: "Provider ID",
				label: catalogMessage("query-parameter.id"),
			},
		},
	},
});

/** The server's own entries with these external IDs, which every account shares. */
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
					inArray(column(entity, "externalId"), libraryIdParameters.list("externalIds")),
					eq(column(entity, "ownership"), literal("global")),
					schemaOwnerPredicate(entity, "entitySchemaPluginId", { kind: "self" }),
					eq(column(entity, "entitySchemaSlug"), libraryIdParameters.value("entitySchemaSlug")),
				),
			}),
		},
	});
})();

/** One exercise's links of one kind. Writing them replaces that exercise's shared links only. */
type LibraryLinks = {
	readonly sourceId: EntityId;
	readonly relationshipSchemaSlug: string;
	readonly links: readonly {
		readonly targetId: EntityId;
		readonly properties: Readonly<Record<string, string>>;
	}[];
};

export const libraryLinkChanges = (groups: readonly LibraryLinks[]): ChangeSet => ({
	globalRelationships: groups.map(({ links, sourceId, relationshipSchemaSlug }) => {
		const source = existingEntity(sourceId);
		return {
			relationshipSchemaSlug,
			selector: { anchor: source, type: "anchored", direction: "outgoing" },
			relationships: links.map(({ targetId, properties }) => ({
				source,
				properties,
				target: existingEntity(targetId),
			})),
		};
	}),
});
