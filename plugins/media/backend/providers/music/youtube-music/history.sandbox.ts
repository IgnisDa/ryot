import { type ExecutionMetadata, executionStartedAt } from "@ryot-app/plugin-backend-sdk/core";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import {
	createYoutubeHistoryClient,
	type HistoryClient,
	type YoutubeMusicHost,
} from "../../../lib/vendors/youtube-music";
import { buildHistory, YoutubeMusicSettings } from "./shared";

type HistoryClientFactory = (
	host: YoutubeMusicHost,
	authCookie: string,
	timezone: string,
) => Effect.Effect<HistoryClient, Effect.Error<ReturnType<typeof createYoutubeHistoryClient>>>;

export const runHistory = (
	input: typeof YoutubeMusicSettings.Type,
	host: YoutubeMusicHost,
	execution: ExecutionMetadata,
	createClient: HistoryClientFactory = createYoutubeHistoryClient,
) =>
	createClient(host, input.authCookie, input.timezone).pipe(
		Effect.flatMap((client) =>
			executionStartedAt(execution).pipe(
				Effect.flatMap((startedAt) => buildHistory(client, input.timezone, startedAt)),
			),
		),
	);

export default defineOperation({
	input: YoutubeMusicSettings,
	name: "YouTube Music history",
	slug: "music.youtube-music.history",
	run: (input, host, execution) =>
		Effect.map(runHistory(input, host, execution), (output) => ({ output })),
	output: Schema.Struct({
		songs: Schema.Array(Schema.Struct({ title: Schema.String, videoId: Schema.String })),
	}),
});
