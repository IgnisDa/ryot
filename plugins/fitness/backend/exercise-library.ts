import { type ChangeSet, existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { DateTime, Effect, Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	inArray,
	isNotNull,
	literal,
	MAX_PAGE_ROWS,
	parameters,
	propertyText,
	schemaOwnerPredicate,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import { EntityId } from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "../shared/messages.generated";
import { exerciseTargetRoleSchema } from "../shared/taxonomy";

/** The most links one run writes; a run always writes every link of a muscle or equipment item. */
const LINKS_PER_RUN = 1000;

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

/** The muscle and equipment links every account shares. */
export const sharedLinksRecipe = (() => {
	const relationship = table("relationship", "sharedLink");
	return defineRecipe({
		map: ({ links }) => Result.succeed(links),
		queries: {
			links: selectedRows(relationship, {
				limit: MAX_PAGE_ROWS,
				orderBy: [ascending(column(relationship, "id"))],
				where: and(
					eq(column(relationship, "ownership"), literal("global")),
					schemaOwnerPredicate(relationship, "relationshipSchemaPluginId", { kind: "self" }),
					inArray(column(relationship, "relationshipSchemaSlug"), [
						literal("exercise-targets"),
						literal("exercise-uses-equipment"),
					]),
				),
				selection: {
					sourceId: selectedField(column(relationship, "sourceEntityId"), EntityId),
					targetId: selectedField(column(relationship, "targetEntityId"), EntityId),
					role: selectedField(
						propertyText(relationship, "role"),
						Schema.NullOr(exerciseTargetRoleSchema),
					),
					relationshipSchemaSlug: selectedField(
						column(relationship, "relationshipSchemaSlug"),
						Schema.String,
					),
				},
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

type SharedLink = {
	readonly sourceId: EntityId;
	readonly targetId: EntityId;
	readonly role: null | string;
	readonly relationshipSchemaSlug: string;
};

/** Adds the shared links of exercises outside the library, which writing a group would remove. */
export const withOtherLinks = (
	groups: readonly LibraryLinks[],
	sharedLinks: readonly SharedLink[],
	libraryExerciseIds: ReadonlySet<EntityId>,
): readonly LibraryLinks[] => {
	const others = sharedLinks.filter(({ sourceId }) => !libraryExerciseIds.has(sourceId));
	return groups.map((group) => {
		const kept: LibraryLinks["links"] = others
			.filter(
				({ targetId, relationshipSchemaSlug }) =>
					targetId === group.targetId && relationshipSchemaSlug === group.relationshipSchemaSlug,
			)
			.map(({ role, sourceId }) => {
				const properties: Record<string, string> = role === null ? {} : { role };
				return { sourceId, properties };
			});
		return { ...group, links: [...group.links, ...kept] };
	});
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
