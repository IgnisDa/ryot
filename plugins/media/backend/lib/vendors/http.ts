import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { decodeHttpJson } from "@ryot-io/plugin-backend-sdk/http";
import { Effect } from "@ryot-io/plugin-kit/effect";

/** Reads a vendor response body; a host failure without a message reports `failureMessage`. */
export const fetchVendorText = (
	host: Pick<ScriptHost, "httpCall">,
	failureMessage: string,
	...request: Parameters<ScriptHost["httpCall"]>
) =>
	host
		.httpCall(...request)
		.pipe(
			Effect.mapBoth({
				onSuccess: (response) => response.body,
				onFailure: (error) => ({ ...error, message: error.message || failureMessage }),
			}),
		);

/** Calls a vendor JSON endpoint; a host failure without a message reports `failureMessage`. */
export const fetchVendorJson = (
	host: Pick<ScriptHost, "httpCall">,
	label: string,
	failureMessage: string,
	...request: Parameters<ScriptHost["httpCall"]>
) =>
	fetchVendorText(host, failureMessage, ...request).pipe(
		Effect.flatMap((body) => decodeHttpJson(body, label)),
	);
