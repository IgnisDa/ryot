import { executionStartedAt } from "@ryot-app/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import { resolvedMediaRef } from "../../imports/source-helpers";
import { toMediaSandboxError } from "../../lib/failures";
import { captureIntegrationRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { failureResult, jsonRecord, progressResult, showEpisodeRef, SinkInput } from "../shared";

const definitionSlug = "integration.kodi";

export const parseKodi = (rawBody: string, occurredAt: string) =>
	Effect.try({
		catch: toMediaSandboxError,
		try: () => {
			const payload = jsonRecord(rawBody);
			const lot = payload["lot"];
			const progress = payload["progress"];
			const rawId = payload["identifier"];
			if (
				(lot !== "movie" && lot !== "show") ||
				typeof progress !== "number" ||
				!Number.isFinite(progress)
			) {
				return failureResult(
					catalogMessage("integration.webhook.invalid-payload", { provider: "Kodi" }),
				);
			}
			let id = "";
			if (typeof rawId === "string") {
				id = rawId.trim();
			}
			if (typeof rawId === "number" && Number.isFinite(rawId)) {
				id = String(rawId);
			}
			if (!id) {
				return failureResult(
					catalogMessage("integration.webhook.missing-identifier", {
						provider: "Kodi",
						database: "TMDB",
					}),
				);
			}
			const locator =
				lot === "show"
					? showEpisodeRef(
							typeof payload["show_season_number"] === "number"
								? payload["show_season_number"]
								: undefined,
							typeof payload["show_episode_number"] === "number"
								? payload["show_episode_number"]
								: undefined,
						)
					: undefined;
			if (lot === "show" && !locator) {
				return failureResult(
					catalogMessage("integration.webhook.missing-episode", { provider: "Kodi" }),
				);
			}
			return progressResult({
				occurredAt,
				consumedOn: ["Kodi"],
				progressPercent: progress,
				entityRef: resolvedMediaRef(lot, "tmdb", id, id),
				...(locator ? { unresolvedEpisode: locator } : {}),
			});
		},
	}).pipe(
		Effect.orElseSucceed(() =>
			failureResult(catalogMessage("integration.webhook.invalid-payload", { provider: "Kodi" })),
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
				return { failures: [], entityGroups: [] };
			}
			const occurredAt = yield* executionStartedAt(execution);
			yield* host.getCurrentIntegration();
			return yield* parseKodi(input.rawBody, occurredAt);
		}).pipe(
			Effect.flatMap((result) => captureIntegrationRecords(definitionSlug, result)),
			Effect.map((output) => ({ output })),
		),
});
