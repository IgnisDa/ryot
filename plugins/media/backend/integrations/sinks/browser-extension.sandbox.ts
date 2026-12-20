import { executionStartedAt } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { asRecord } from "@ryot-io/plugin-backend-sdk/wire";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { captureIntegrationRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput } from "../shared";
import { parsePlayback } from "./playback";

const definitionSlug = "integration.browser-extension";

const siteNames = new Map([
	["hbo.com", "hbo"],
	["max.com", "max"],
	["youtu.be", "youtube"],
	["youtube.com", "youtube"],
]);

const normalizeHost = (host: string) => host.toLowerCase().replace(/^www\./, "");

const browserSite = (disabledSites: readonly string[], url?: string) => {
	if (!url || (disabledSites.length === 0 && !URL.canParse(url))) {
		return "ryot_browser_extension";
	}
	const hostname = normalizeHost(new URL(url).hostname);
	if (disabledSites.some((site) => hostname.endsWith(normalizeHost(site)))) {
		return undefined;
	}
	const domain = hostname.split(".").slice(-2);
	return siteNames.get(domain.join(".")) ?? domain[0] ?? "ryot_browser_extension";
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
			const settings = asRecord(integration.providerSpecifics);
			const disabledSites = Array.isArray(settings?.["disabledSites"])
				? settings["disabledSites"].filter((site): site is string => typeof site === "string")
				: [];
			return yield* parsePlayback({
				occurredAt,
				rawBody: input.rawBody,
				provider: "Browser extension",
				consumedOn: (url) => browserSite(disabledSites, url),
			});
		}).pipe(
			Effect.flatMap((result) => captureIntegrationRecords(definitionSlug, result)),
			Effect.map((output) => ({ output })),
		),
});
