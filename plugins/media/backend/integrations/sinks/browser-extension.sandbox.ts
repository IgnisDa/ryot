import { executionStartedAt } from "@ryot-app/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { asRecord } from "@ryot-app/plugin-backend-sdk/wire";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { catalogMessage } from "../../../shared/messages.generated";
import { resolvedMediaRef } from "../../imports/source-helpers";
import { toMediaSandboxError } from "../../lib/failures";
import { captureIntegrationRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import {
	emptyResult,
	failureResult,
	jsonRecord,
	progressResult,
	showEpisodeRef,
	SinkInput,
} from "../shared";

const definitionSlug = "integration.browser-extension";

const hostname = (url?: string) => {
	if (!url || !URL.canParse(url)) {
		return "ryot_browser_extension";
	}
	const parts = new URL(url).hostname
		.toLowerCase()
		.replace(/^www\./, "")
		.split(".");
	const host = parts.slice(-2).join(".");
	return (
		(
			{
				"hbo.com": "hbo",
				"max.com": "max",
				"youtu.be": "youtube",
				"youtube.com": "youtube",
			} as Record<string, string>
		)[host] ??
		host.split(".")[0] ??
		"ryot_browser_extension"
	);
};

export default defineOperation({
	input: SinkInput,
	slug: definitionSlug,
	output: IntegrationArtifactOutput,
	name: "Ryot browser extension sink",
	run: (input, host, execution) =>
		Effect.gen(function* () {
			if ("ingestionConfirmation" in input) {
				return { failures: [], entityGroups: [] };
			}
			const occurredAt = yield* executionStartedAt(execution);
			const integration = yield* host.getCurrentIntegration();
			return yield* Effect.try({
				catch: toMediaSandboxError,
				try: () => {
					const payload = jsonRecord(input.rawBody);
					const data = asRecord(payload["data"]) ?? payload;
					const settings = asRecord(integration.providerSpecifics);
					const url = typeof payload["url"] === "string" ? payload["url"] : undefined;
					const disabled = Array.isArray(settings?.["disabledSites"])
						? settings["disabledSites"].filter((site): site is string => typeof site === "string")
						: [];
					if (
						url &&
						disabled.some((site) =>
							new URL(url).hostname
								.toLowerCase()
								.replace(/^www\./, "")
								.endsWith(site.toLowerCase().replace(/^www\./, "")),
						)
					) {
						return emptyResult();
					}
					const lot = data["lot"];
					const id =
						typeof data["identifier"] === "string" || typeof data["identifier"] === "number"
							? String(data["identifier"]).trim()
							: "";
					const progress =
						typeof data["progress"] === "string" ? Number(data["progress"]) : data["progress"];
					if (
						(lot !== "movie" && lot !== "show") ||
						!id ||
						typeof progress !== "number" ||
						!Number.isFinite(progress)
					) {
						return failureResult(
							catalogMessage("integration.webhook.invalid-payload", {
								provider: "Browser extension",
							}),
						);
					}
					const locator =
						lot === "show"
							? showEpisodeRef(
									Number(data["show_season_number"]),
									Number(data["show_episode_number"]),
								)
							: undefined;
					if (lot === "show" && !locator) {
						return failureResult(
							catalogMessage("integration.webhook.missing-episode", {
								provider: "Browser extension",
							}),
						);
					}
					return progressResult({
						occurredAt,
						progressPercent: progress,
						consumedOn: [hostname(url)],
						entityRef: resolvedMediaRef(lot, "tmdb", id, id),
						...(locator ? { unresolvedEpisode: locator } : {}),
					});
				},
			}).pipe(
				Effect.orElseSucceed(() =>
					failureResult(
						catalogMessage("integration.webhook.invalid-payload", {
							provider: "Browser extension",
						}),
					),
				),
			);
		}).pipe(
			Effect.flatMap((result) => captureIntegrationRecords(definitionSlug, result)),
			Effect.map((output) => ({ output })),
		),
});
