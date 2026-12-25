import {
	LIBRARY_BULK_ACTION_BATCH,
	type LibraryBulkAction,
	LibraryBulkActionInput,
} from "@ryot-io/contract/modules/entity-providers/schemas";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Array, Effect, Schema } from "effect";

import type { RyotClient } from "../client/client";
import type { BrowserBulkAction } from "./selection-bar";

/** A plugin's own bulk action, which runs its operation over the picked entities a batch at a time. */
export const libraryBulkAction = (
	client: RyotClient,
	target: { readonly entitySchemaSlug: string; readonly packageId: PluginPackageId },
	{ key, icon, label, warning, operationSlug }: LibraryBulkAction,
): BrowserBulkAction => ({
	icon,
	label,
	warning,
	danger: warning !== undefined,
	run: (entityIds) => {
		const batches = Array.chunksOf(entityIds, LIBRARY_BULK_ACTION_BATCH);
		return Effect.forEach(
			batches,
			(batch, index) =>
				client.operations.invoke({
					refreshOnSuccess: index === batches.length - 1,
					input: { action: key, entityIds: batch, entitySchemaSlug: target.entitySchemaSlug },
					contract: {
						operationSlug,
						output: Schema.Unknown,
						packageId: target.packageId,
						input: LibraryBulkActionInput,
					},
				}),
			{ discard: true },
		).pipe(Effect.as(true));
	},
});
