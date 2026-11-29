import type { ScriptHost } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { asRecord } from "@ryot-app/plugin-backend-sdk/wire";

import type { UnknownRecord } from "../records";
import { decodeJsonResponse } from "../records";

/** Calls a vendor JSON endpoint; a host failure without a message reports `failureMessage`. */
export const fetchVendorJson = (
	host: Pick<ScriptHost, "httpCall">,
	label: string,
	failureMessage: string,
	...request: Parameters<ScriptHost["httpCall"]>
) =>
	host.httpCall(...request).pipe(
		Effect.mapError((error) => ({ ...error, message: error.message || failureMessage })),
		Effect.flatMap((response) => decodeJsonResponse(response.body, label)),
	);

/** The message of a GraphQL payload's first error, or null when the payload reports none. */
export const graphqlErrorMessage = (payload: null | UnknownRecord) => {
	const errors = payload?.["errors"];
	if (!Array.isArray(errors) || errors.length === 0) {
		return null;
	}
	const message = asRecord(errors[0])?.["message"];
	return typeof message === "string" && message.trim() ? message.trim() : "unknown GraphQL error";
};
