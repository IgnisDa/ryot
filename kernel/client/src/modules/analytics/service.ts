import { Cause, Context, Effect, Layer } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import {
	type UmamiCollectionType,
	umamiEndpoint,
	type UmamiEvent,
	umamiRequestBody,
	type UmamiSettings,
} from "#/modules/analytics/payload";

const browserEnvironment = (serverUrl: string) => ({
	hostname: new URL(serverUrl).hostname,
	referrer: globalThis.document.referrer,
	language: globalThis.navigator.language,
	screen: `${globalThis.screen.width}x${globalThis.screen.height}`,
});

export class AnalyticsService extends Context.Service<AnalyticsService>()(
	"@ryot-app/kernel-client/modules/analytics/service/AnalyticsService",
	{
		make: Effect.map(HttpClient.HttpClient, (http) => ({
			send: (options: {
				readonly event: UmamiEvent;
				readonly serverUrl: string;
				readonly distinctId: string;
				readonly settings: UmamiSettings;
				readonly type: UmamiCollectionType;
			}) =>
				Effect.suspend(() =>
					http.execute(
						HttpClientRequest.post(umamiEndpoint(options.settings.hostUrl)).pipe(
							HttpClientRequest.bodyJsonUnsafe(
								umamiRequestBody({
									...options,
									environment: browserEnvironment(options.serverUrl),
								}),
							),
						),
					),
				).pipe(
					Effect.asVoid,
					Effect.catchCause((cause) =>
						Effect.logDebug("Umami event delivery failed", Cause.pretty(cause)),
					),
				),
		})),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
