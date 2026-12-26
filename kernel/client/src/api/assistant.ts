import { Effect } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

export const reportAssistantReply = (body: {
	reason: string;
	excerpt?: string;
	explanation?: string;
}) =>
	Effect.flatMap(HttpClient.HttpClient, (http) =>
		HttpClientRequest.post("https://ryot.io/api/ryo-reports").pipe(
			HttpClientRequest.bodyJson(body),
			Effect.flatMap(http.execute),
			Effect.provideService(HttpClient.TracerPropagationEnabled, false),
			Effect.provideService(FetchHttpClient.RequestInit, {
				redirect: "error",
				credentials: "omit",
				referrerPolicy: "no-referrer",
			}),
			Effect.match({ onFailure: () => false, onSuccess: (response) => response.status === 204 }),
		),
	);
