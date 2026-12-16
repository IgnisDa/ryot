import { Result, Schema } from "@ryot-io/plugin-kit/effect";
import {
	and,
	ascending,
	column,
	defineRecipe,
	eq,
	exists,
	inArray,
	isNotNull,
	isNull,
	literal,
	neq,
	schemaOwnerPredicate,
	selectedField,
	selectedInclude,
	selectedRows,
	table,
} from "@ryot-io/plugin-kit/ryotql";
import type { PluginIdentityReference } from "@ryot-io/plugin-kit/schema";

import { mediaMonitoringParameters } from "../../shared/media-monitoring-operations";
import {
	builtinMediaEntitySchemaSlugs,
	mediaMonitorableEntitySchemaSlugs,
} from "../../shared/media-schema-slugs";

const providerBackedFilter = (
	entity: ReturnType<typeof table>,
	entitySchemaSlugs: ReadonlyArray<string>,
) =>
	and(
		eq(column(entity, "ownership"), literal("global")),
		isNotNull(column(entity, "externalId")),
		isNotNull(column(entity, "providerId")),
		inArray(
			column(entity, "entitySchemaSlug"),
			entitySchemaSlugs.map((slug) => literal(slug)),
		),
	);

const targetSelection = (entity: ReturnType<typeof table>) => ({
	entityId: selectedField(column(entity, "id"), Schema.String),
	externalId: selectedField(column(entity, "externalId"), Schema.String),
	providerId: selectedField(column(entity, "providerId"), Schema.String),
	entitySchemaSlug: selectedField(column(entity, "entitySchemaSlug"), Schema.String),
});

const monitoringRelationshipFilter = (
	entity: ReturnType<typeof table>,
	relationship: ReturnType<typeof table>,
) =>
	and(
		eq(column(relationship, "sourceEntityId"), column(entity, "id")),
		eq(column(relationship, "relationshipSchemaPluginId"), column(entity, "entitySchemaPluginId")),
		neq(column(relationship, "ownership"), literal("global")),
		eq(column(relationship, "relationshipSchemaSlug"), literal("media-monitoring")),
	);

export const mediaMonitoringTargetsRecipe = (reference: PluginIdentityReference) => {
	const entity = table("entity", "entity");
	const relationship = table("relationship", "monitoringRelationship");
	return defineRecipe({
		parameters: mediaMonitoringParameters.schema,
		map: ({ targets }) =>
			Result.succeed(
				targets.items.map((target) => ({
					entityId: target.entityId,
					externalId: target.externalId,
					providerId: target.providerId,
					entitySchemaSlug: target.entitySchemaSlug,
					monitoringLibraryId: target.monitoringLibraries.items[0]?.libraryEntityId ?? null,
				})),
			),
		queries: {
			targets: selectedRows(entity, {
				limit: 100,
				selection: targetSelection(entity),
				orderBy: [ascending(column(entity, "id"))],
				where: and(
					schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
					providerBackedFilter(entity, mediaMonitorableEntitySchemaSlugs),
					inArray(column(entity, "id"), mediaMonitoringParameters.list("entityIds")),
				),
				include: {
					monitoringLibraries: selectedInclude(relationship, {
						limit: 1,
						where: monitoringRelationshipFilter(entity, relationship),
						orderBy: [ascending(column(relationship, "targetEntityId"))],
						selection: {
							libraryEntityId: selectedField(column(relationship, "targetEntityId"), Schema.String),
						},
					}),
				},
			}),
		},
	});
};

export const mediaMonitoringSweepRecipe = (reference: PluginIdentityReference) => {
	const entity = table("entity", "entity");
	const relationship = table("relationship", "monitoringRelationship");
	return defineRecipe({
		map: ({ targets }) =>
			Result.succeed({ items: targets.items, nextCursor: targets.pageInfo.nextCursor }),
		queries: {
			targets: selectedRows(entity, {
				limit: 100,
				selection: targetSelection(entity),
				orderBy: [ascending(column(entity, "id"))],
				where: and(
					schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
					providerBackedFilter(entity, mediaMonitorableEntitySchemaSlugs),
					exists(relationship, { where: monitoringRelationshipFilter(entity, relationship) }),
				),
			}),
		},
	});
};

/**
 * Finished provider-backed titles whose details were never fetched in full, so their recommendations
 * are missing from suggestions.
 */
export const mediaFinishedTitlesSweepRecipe = (reference: PluginIdentityReference) => {
	const entity = table("entity", "entity");
	const completion = table("event", "completion");
	return defineRecipe({
		map: ({ targets }) =>
			Result.succeed({ items: targets.items, nextCursor: targets.pageInfo.nextCursor }),
		queries: {
			targets: selectedRows(entity, {
				limit: 100,
				selection: targetSelection(entity),
				orderBy: [ascending(column(entity, "id"))],
				where: and(
					schemaOwnerPredicate(entity, "entitySchemaPluginId", reference),
					providerBackedFilter(entity, builtinMediaEntitySchemaSlugs),
					isNull(column(entity, "relatedPopulatedAt")),
					exists(completion, {
						where: and(
							eq(column(completion, "entityId"), column(entity, "id")),
							schemaOwnerPredicate(completion, "eventSchemaPluginId", reference),
							eq(column(completion, "eventSchemaSlug"), literal("complete")),
						),
					}),
				),
			}),
		},
	});
};
