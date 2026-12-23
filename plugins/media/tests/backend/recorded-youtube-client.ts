import type { YoutubeiHost } from "@ryot-io/plugin-backend-sdk/youtubei";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { createYoutubeClient } from "../../backend/lib/vendors/youtube";

/** A YouTube client whose host answers with `responses` in order, one endpoint for all or one for each. */
export const recordedYoutubeClient = (
	endpoints: string | readonly string[],
	responses: readonly unknown[],
	language = "en",
) => {
	const requests: { path: string; body: unknown; method: string }[] = [];
	const host: YoutubeiHost = {
		httpCall: (method, url, options) =>
			Effect.gen(function* () {
				const request = {
					method,
					path: new URL(url).pathname,
					body: yield* Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))(
						options?.body ?? "{}",
					).pipe(Effect.orDie),
				};
				const response = responses[requests.length];
				const path = typeof endpoints === "string" ? endpoints : endpoints[requests.length];
				requests.push(request);
				if (request.path !== `/youtubei/v1/${path}` || response === undefined) {
					return yield* Effect.die(`Unexpected YouTube request: ${request.path}`);
				}
				if (response instanceof Error) {
					return yield* Effect.fail({ message: response.message });
				}
				return {
					status: 200,
					headers: { "content-type": "application/json" },
					body: yield* Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))(response).pipe(
						Effect.orDie,
					),
				};
			}),
	};
	return createYoutubeClient(host, language).pipe(Effect.map((client) => ({ client, requests })));
};
