import { executionStartedAt } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import { resolvedMediaRef } from "../../imports/source-helpers";
import { captureIntegrationRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { emptyResult, failureResult, progressResult, showEpisodeRef, SinkInput } from "../shared";

const definitionSlug = "integration.kodi";

const provider = "Kodi";

const EpisodeCoordinate = Schema.optionalKey(Schema.NullOr(Schema.Finite));

const PlaybackPayload = Schema.Struct({
	progress: Schema.Finite,
	show_season_number: EpisodeCoordinate,
	show_episode_number: EpisodeCoordinate,
	lot: Schema.Literals(["movie", "show"]),
	identifier: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))),
});

const decodePlayback = Schema.decodeEffect(Schema.fromJsonString(PlaybackPayload));

export const parseKodi = (rawBody: string, occurredAt: string) =>
	decodePlayback(rawBody).pipe(
		Effect.map((payload) => {
			const id = String(payload.identifier ?? "").trim();
			if (!id) {
				return failureResult(
					catalogMessage("integration.webhook.missing-identifier", { provider, database: "TMDB" }),
				);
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
				consumedOn: [provider],
				progressPercent: payload.progress,
				entityRef: resolvedMediaRef(payload.lot, "tmdb", id, id),
				...(locator ? { unresolvedEpisode: locator } : {}),
			});
		}),
		Effect.orElseSucceed(() =>
			failureResult(catalogMessage("integration.webhook.invalid-payload", { provider })),
		),
	);

export default defineOperation({
	input: SinkInput,
	name: "Kodi sink",
	slug: definitionSlug,
	output: IntegrationArtifactOutput,
	run: (input, host, execution) =>
		Effect.gen(function* () {
			if ("ingestionConfirmation" in input) {
				return emptyResult();
			}
			const occurredAt = yield* executionStartedAt(execution);
			yield* host.getCurrentIntegration();
			return yield* parseKodi(input.rawBody, occurredAt);
		}).pipe(
			Effect.flatMap((result) => captureIntegrationRecords(definitionSlug, result)),
			Effect.map((output) => ({ output })),
		),
});
