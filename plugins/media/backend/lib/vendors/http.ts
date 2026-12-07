import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { decodeHttpJson } from "@ryot-io/plugin-backend-sdk/http";
import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import type { UnknownRecord } from "../records";

/** Calls a vendor JSON endpoint; a host failure without a message reports `failureMessage`. */
export const fetchVendorJson = (
	host: Pick<ScriptHost, "httpCall">,
	label: string,
	failureMessage: string,
	...request: Parameters<ScriptHost["httpCall"]>
) =>
	host.httpCall(...request).pipe(
		Effect.mapError((error) => ({ ...error, message: error.message || failureMessage })),
		Effect.flatMap((response) => decodeHttpJson(response.body, label)),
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
