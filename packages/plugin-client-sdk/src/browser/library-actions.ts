import {
	LIBRARY_BULK_ACTION_BATCH,
	type LibraryBulkAction,
	LibraryBulkActionInput,
} from "@ryot-io/contract/modules/entity-providers/schemas";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Effect, Schema } from "effect";

import type { RyotClient } from "../client/client";
import type { BrowserBulkAction } from "./bulk-run";

/** A plugin's own bulk action, which runs its operation over the picked entities a batch at a time. */
export const libraryBulkAction = (
	client: RyotClient,
	target: { readonly entitySchemaSlug: string; readonly packageId: PluginPackageId },
	{ key, icon, label, warning, operationSlug }: LibraryBulkAction,
): BrowserBulkAction => ({
	icon,
	label,
	warning,
	kind: "batches",
	danger: warning !== undefined,
	batchSize: LIBRARY_BULK_ACTION_BATCH,
	write: ({ entityIds, submittedAt, idempotencyKey }) =>
		client.operations
			.invoke({
				submittedAt,
				idempotencyKey,
				refreshOnSuccess: false,
				input: { entityIds, action: key, entitySchemaSlug: target.entitySchemaSlug },
				contract: {
					operationSlug,
					output: Schema.Unknown,
					packageId: target.packageId,
					input: LibraryBulkActionInput,
				},
			})
			.pipe(Effect.asVoid),
});
