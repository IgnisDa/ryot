import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { createYoutubeHistoryClient as createSdkYoutubeHistoryClient } from "@ryot-io/plugin-backend-sdk/youtubei";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { isNamedTimeZone } from "@ryot-io/plugin-kit/schema";

import { type MediaSandboxError, toMediaSandboxError } from "../failures";
import type { YoutubeHost } from "./youtube";

export type HistoryClient = {
	readonly getMusicHistory: () => Effect.Effect<unknown, MediaSandboxError>;
	readonly getVideoHistory: (continuation?: string) => Effect.Effect<unknown, MediaSandboxError>;
};

/** What reading the history of a signed-in account needs. */
export const YoutubeAccountSettings = Schema.Struct({
	authCookie: Schema.Trim.pipe(
		Schema.check(Schema.isMinLength(1, { message: "authCookie is required" })),
	),
	timezone: Schema.Trim.pipe(
		Schema.check(
			Schema.makeFilter((value) => isNamedTimeZone(value) || "timezone must be an IANA time zone"),
		),
	),
});

export const createYoutubeHistoryClient = (
	host: YoutubeHost,
	authCookie: string,
	timezone: string,
) =>
	createSdkYoutubeHistoryClient(host, authCookie, timezone).pipe(
		Effect.mapBoth({
			onFailure: toMediaSandboxError,
			onSuccess: (client): HistoryClient => ({
				getMusicHistory: () => client.getMusicHistory().pipe(Effect.mapError(toMediaSandboxError)),
				getVideoHistory: (continuation) =>
					client.getVideoHistory(continuation).pipe(Effect.mapError(toMediaSandboxError)),
			}),
		}),
	);

export type HistoryClientFactory = (
	host: YoutubeHost,
	authCookie: string,
	timezone: string,
) => Effect.Effect<HistoryClient, Effect.Error<ReturnType<typeof createYoutubeHistoryClient>>>;

/** Whether a history entry is the prompt YouTube shows when it does not accept the sign-in. */
export const isSignInPrompt = (item: unknown) => {
	const message = asRecord(asRecord(item)?.["messageRenderer"]);
	const button = asRecord(asRecord(message?.["button"])?.["buttonRenderer"]);
	return asRecord(asRecord(button?.["navigationEndpoint"])?.["signInEndpoint"]) !== null;
};
