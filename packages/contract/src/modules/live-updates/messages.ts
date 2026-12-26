import { Schema } from "effect";

import { AssistantConversationId, AssistantTurnId, EntityId } from "../../schema/brands";

export const EntityUpdatedReason = Schema.Literals([
	"populated",
	"translated",
	"enrichment-updated",
]);
export type EntityUpdatedReason = typeof EntityUpdatedReason.Type;

export const EntityUpdatedMessage = Schema.Struct({
	entityId: EntityId,
	reason: EntityUpdatedReason,
});
export type EntityUpdatedMessage = typeof EntityUpdatedMessage.Type;

export const EntityUpdatedFrame = Schema.Struct({
	...EntityUpdatedMessage.fields,
	type: Schema.Literal("entity-updated"),
});
export type EntityUpdatedFrame = typeof EntityUpdatedFrame.Type;

const DerivedDataUpdatedFrame = Schema.Struct({ type: Schema.Literal("derived-data-updated") });

const AssistantUpdatedFrame = Schema.Struct({
	revision: Schema.Int,
	turnId: AssistantTurnId,
	conversationId: AssistantConversationId,
	type: Schema.Literal("assistant-updated"),
});
type AssistantUpdatedFrame = typeof AssistantUpdatedFrame.Type;

export const LiveUpdateFrame = Schema.Union([
	EntityUpdatedFrame,
	DerivedDataUpdatedFrame,
	AssistantUpdatedFrame,
]);
export type LiveUpdateFrame = typeof LiveUpdateFrame.Type;

export const LIVE_UPDATES_CONNECTED_EVENT = "connected";

export const MAX_INTEREST_ENTITY_IDS = 500;
export const MAX_FOREGROUND_ENTITY_IDS = 50;
export const MAX_POPULATE_ENTITY_IDS = 100;

/**
 * How much of an entity a page needs, each level including the ones before it: `visible` its details
 * in the background, `foreground` everything about it now, `assets` also the full provider image set.
 */
export const EntityInterest = Schema.Literals(["visible", "foreground", "assets"]);
export type EntityInterest = typeof EntityInterest.Type;

export const PopulateEntitiesBody = Schema.Struct({
	interest: EntityInterest,
	entityIds: Schema.Array(Schema.String).check(Schema.isMaxLength(MAX_POPULATE_ENTITY_IDS)),
});
export type PopulateEntitiesBody = typeof PopulateEntitiesBody.Type;
