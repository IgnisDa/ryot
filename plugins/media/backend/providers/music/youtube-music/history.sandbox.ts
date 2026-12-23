import { type ExecutionMetadata, executionStartedAt } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import type { YoutubeHost } from "../../../lib/vendors/youtube";
import {
	createYoutubeHistoryClient,
	type HistoryClientFactory,
	YoutubeAccountSettings,
} from "../../../lib/vendors/youtube-history";
import { buildHistory } from "./shared";

export const runHistory = (
	input: typeof YoutubeAccountSettings.Type,
	host: YoutubeHost,
	execution: ExecutionMetadata,
	createClient: HistoryClientFactory = createYoutubeHistoryClient,
) =>
	createClient(host, input.authCookie, input.timezone).pipe(
		Effect.flatMap((client) =>
			executionStartedAt(execution).pipe(
				Effect.flatMap((startedAt) => buildHistory(client, input.timezone, startedAt)),
			),
		),
		Effect.map(({ songs }) => ({ songs })),
	);

export default defineOperation({
	input: YoutubeAccountSettings,
	name: "YouTube Music history",
	slug: "music.youtube-music.history",
	run: (input, host, execution) =>
		Effect.map(runHistory(input, host, execution), (output) => ({ output })),
	output: Schema.Struct({
		songs: Schema.Array(Schema.Struct({ title: Schema.String, videoId: Schema.String })),
	}),
});
