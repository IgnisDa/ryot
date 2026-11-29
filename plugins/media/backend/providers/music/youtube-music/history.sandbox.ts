import { type ExecutionMetadata, executionStartedAt } from "@ryot-app/plugin-backend-sdk/core";
import { defineManifest, defineScript } from "@ryot-app/plugin-backend-sdk/driver";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";

import {
	createYoutubeHistoryClient,
	type HistoryClient,
	type YoutubeMusicHost,
} from "../../../lib/vendors/youtube-music";
import { buildHistory, YoutubeMusicSettings } from "./shared";

export const manifest = defineManifest({
	kind: "script",
	name: "YouTube Music history",
	slug: "music.youtube-music.history",
});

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

export default defineScript({
	manifest,
	run: runHistory,
	input: YoutubeMusicSettings,
	output: Schema.Struct({
		songs: Schema.Array(Schema.Struct({ title: Schema.String, videoId: Schema.String })),
	}),
});
