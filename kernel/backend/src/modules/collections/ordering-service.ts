import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import { COLLECTION_MEMBERSHIP_SLUG } from "@ryot-io/contract/modules/collections/membership";
import {
	CollectionConflict,
	CollectionNotFound,
	type ReorderMembershipBody,
} from "@ryot-io/contract/modules/collections/schemas";
import { Context, Effect, Layer } from "effect";

import { EntitiesRepository } from "#modules/entities/repository";
import { makeAccountAdmission } from "#modules/mutations/account-admission";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";

import { CollectionsRepository } from "./repository";

export class CollectionOrderingService extends Context.Service<CollectionOrderingService>()(
	"@ryot-io/kernel-backend/modules/collections/ordering-service/CollectionOrderingService",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const admission = yield* makeAccountAdmission;
			const collections = yield* CollectionsRepository;
			const entities = yield* EntitiesRepository;
			const relationships = yield* RelationshipsRepository;
			const entitlements = yield* EntitlementService;
			const reorder = Effect.fn("CollectionOrderingService.reorder")(function* (
				user: CurrentUserValue,
				input: ReorderMembershipBody,
			) {
				yield* entitlements.require("pro");
				return yield* session.transaction(
					Effect.gen(function* () {
						yield* admission.admitAccount(user.id);
						yield* entities.lockEntityReferencesByIds([
							input.collectionId,
							input.entityId,
							...("entityId" in input.destination ? [input.destination.entityId] : []),
						]);
						yield* relationships.lockCollectionOrders([
							{
								scope: "user",
								userId: user.id,
								sourceEntityId: input.entityId,
								relationshipSchemaPluginId: null,
								targetEntityId: input.collectionId,
								relationshipSchemaSlug: COLLECTION_MEMBERSHIP_SLUG,
							},
						]);
						const collection = yield* collections.getOrderRevision(input.collectionId, user.id);
						if (collection === null) {
							return yield* new CollectionNotFound({
								reason: { code: "collection-not-found", collectionId: input.collectionId },
							});
						}
						const scope = { userId: user.id, collectionId: input.collectionId };
						if (collection !== input.expectedRevision) {
							if (
								yield* relationships.isCollectionMemberAt(scope, input.entityId, input.destination)
							) {
								return { orderRevision: collection, collectionId: input.collectionId };
							}
							return yield* new CollectionConflict({ reason: { code: "order-stale" } });
						}
						yield* relationships.moveCollectionMember(scope, input.entityId, input.destination);
						const orderRevision = yield* collections.getOrderRevision(input.collectionId, user.id);
						if (orderRevision === null) {
							return yield* Effect.die("Locked collection disappeared");
						}
						return { orderRevision, collectionId: input.collectionId };
					}),
				);
			});
			return { reorder };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
