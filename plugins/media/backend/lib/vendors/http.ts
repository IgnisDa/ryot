import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import { decodeHttpJson } from "@ryot-io/plugin-backend-sdk/http";
import { Effect } from "@ryot-io/plugin-kit/effect";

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
