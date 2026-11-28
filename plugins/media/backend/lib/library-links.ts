import { existingEntity, type RelationshipUpsert } from "@ryot-app/plugin-backend-sdk/core";
import { EntityId } from "@ryot-app/plugin-kit/schema";

/** Links a title to the user's Media library, merging into a link it already has. */
export const libraryLinkUpsert = (
	relationshipSchemaSlug: "in-media-library" | "media-monitoring",
	entityId: string,
	libraryId: string,
): RelationshipUpsert => ({
	properties: {},
	relationshipSchemaSlug,
	propertiesMode: "merge",
	source: existingEntity(EntityId.make(entityId)),
	target: existingEntity(EntityId.make(libraryId)),
});
