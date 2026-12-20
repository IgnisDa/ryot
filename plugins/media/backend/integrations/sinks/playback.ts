import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import { PlaybackPayload } from "../../../shared/playback-payload";
import { resolvedMediaRef } from "../../imports/source-helpers";
import { emptyResult, failureResult, progressResult, showEpisodeRef } from "../shared";

const decodePlayback = Schema.decodeUnknownEffect(PlaybackPayload);

export const parsePlayback = (input: {
	rawBody: string;
	occurredAt: string;
	provider: "Kodi" | "Browser extension";
	consumedOn: (url?: string) => string | undefined;
}) => {
	const { rawBody, provider, occurredAt } = input;
	const invalidPayload = () =>
		failureResult(catalogMessage("integration.webhook.invalid-payload", { provider }));
	return Effect.gen(function* () {
		const record = yield* Schema.decodeEffect(
			Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
		)(rawBody);
		const url = record["url"];
		const consumedOn = input.consumedOn(typeof url === "string" ? url : undefined);
		if (consumedOn === undefined) {
			return emptyResult();
		}
		const payload = yield* decodePlayback(record);
		const id = String(payload.identifier ?? "").trim();
		if (!id) {
			return provider === "Kodi"
				? failureResult(
						catalogMessage("integration.webhook.missing-identifier", {
							provider,
							database: "TMDB",
						}),
					)
				: invalidPayload();
		}
		const locator =
			payload.lot === "show"
				? showEpisodeRef(
						payload.show_season_number ?? undefined,
						payload.show_episode_number ?? undefined,
					)
				: undefined;
		if (payload.lot === "show" && !locator) {
			return failureResult(catalogMessage("integration.webhook.missing-episode", { provider }));
		}
		return progressResult({
			occurredAt,
			consumedOn: [consumedOn],
			progressPercent: payload.progress,
			entityRef: resolvedMediaRef(payload.lot, "tmdb", id, id),
			...(locator ? { unresolvedEpisode: locator } : {}),
		});
	}).pipe(Effect.orElseSucceed(invalidPayload));
};
