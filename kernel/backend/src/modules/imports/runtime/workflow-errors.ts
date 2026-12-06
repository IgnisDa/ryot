import { unknownToMessage } from "@ryot-app/contract/errors";
import { ImportRunFailureReason } from "@ryot-app/contract/modules/imports/schemas";
import { stampedBoundaryReasonOfError } from "@ryot-app/contract/modules/scripts/boundary-reason";
import { Schema } from "effect";

import { IngestionPayloadError } from "#modules/assets/storage/ingestion-payloads";

export class ImportRunError extends Schema.TaggedError<
	ImportRunError,
	{ readonly brand: unique symbol }
>()("ImportRunError", {
	message: Schema.String,
	reason: Schema.optional(ImportRunFailureReason),
}) {}

const failureReasonOf = (cause: unknown): undefined | ImportRunFailureReason => {
	if (cause instanceof IngestionPayloadError) {
		return {
			code: cause.kind === "unavailable" ? "captured-input-unavailable" : "captured-input-corrupt",
		};
	}
	const boundary = stampedBoundaryReasonOfError(cause);
	return boundary?.code === "operation-rejected"
		? { detail: boundary.reason, code: "input-transformation-failed" }
		: undefined;
};

export const toWorkflowError = (cause: unknown) => {
	if (cause instanceof ImportRunError) {
		return cause;
	}
	const reason = failureReasonOf(cause);
	return new ImportRunError({
		message: unknownToMessage(cause),
		...(reason === undefined ? {} : { reason }),
	});
};
