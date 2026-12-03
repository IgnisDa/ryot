import { existingEntity } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { executeRyotqlRecipe } from "@ryot-app/plugin-backend-sdk/ryotql";
import { EntityId } from "@ryot-app/plugin-kit/schema";

import { mediaCopyRelationship } from "../../../shared/media-copy";
import { mediaCopiesRecipe, mediaCopyBatchSize } from "../../../shared/media-copy-recipes";
import { userMediaLibraryRecipe } from "../../../shared/user-media-library";
import { inventoryReconcileInput, inventoryReconcileOutput } from "./reconciliation";

const reference = { kind: "self" } as const;

export default defineOperation({
	input: inventoryReconcileInput,
	output: inventoryReconcileOutput,
	slug: "integration.reconcile-inventory",
	name: "Reconcile a completed media inventory",
	run: (input, host) =>
		Effect.gen(function* () {
			const integration = yield* host.getCurrentIntegration();
			const inventory =
				integration.provider === "jellyfin_inventory" || integration.provider === "emby_inventory";
			if (!inventory && integration.providerSpecifics["syncCopies"] !== true) {
				return { output: { done: true } };
			}
			const [copies, library] = yield* Effect.all([
				executeRyotqlRecipe(
					host.executeRyotql,
					mediaCopiesRecipe(reference),
					{ notSeenInRun: input.runId, integrationSourceKey: integration.sourceKey },
					{ pages: { copies: { limit: mediaCopyBatchSize } } },
				),
				executeRyotqlRecipe(host.executeRyotql, userMediaLibraryRecipe(reference), {}),
			]);
			const output = { done: !copies.pageInfo.hasMore };
			if (copies.items.length === 0) {
				return { output };
			}
			const source = existingEntity(EntityId.make(library.entityId));
			return {
				output,
				changes: {
					relationships: {
						deletes: copies.items.map((copy) => ({
							source,
							key: copy.id,
							relationshipSchemaSlug: mediaCopyRelationship,
							target: existingEntity(EntityId.make(copy.entityId)),
						})),
					},
				},
			};
		}),
});
