import { Effect, Schema } from "@ryot-app/plugin-kit/effect";

import type { ScriptHost } from "./core/script-host";

export class HttpJsonError extends Schema.TaggedError<
	HttpJsonError,
	{ readonly brand: unique symbol }
>()("HttpJsonError", { message: Schema.String }) {}

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

/** Decodes a response body as JSON; `label` names the service in the failure. */
export const decodeHttpJson = (body: string, label: string) =>
	decodeJson(body).pipe(
		Effect.mapError(() => new HttpJsonError({ message: `${label} returned invalid JSON` })),
	);

/** Calls a JSON endpoint; `label` names the service when its body is not JSON. */
export const httpCallJson = (
	host: Pick<ScriptHost, "httpCall">,
	label: string,
	...request: Parameters<ScriptHost["httpCall"]>
) =>
	host
		.httpCall(...request)
		.pipe(Effect.flatMap((response) => decodeHttpJson(response.body, label)));
