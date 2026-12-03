import { executionStartedAt } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { captureIntegrationRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput } from "../shared";
import { findJellyfinShow } from "./jellyfin-episode";
import { parseMediaServer } from "./shared";

const definitionSlug = "integration.jellyfin-sink";

export default defineOperation({
	input: SinkInput,
	slug: definitionSlug,
	name: "Jellyfin sink",
	output: IntegrationArtifactOutput,
	run: (input, host, execution) =>
		Effect.gen(function* () {
			if ("ingestionConfirmation" in input) {
				return { failures: [], entityGroups: [] };
			}
			const occurredAt = yield* executionStartedAt(execution);
			const integration = yield* host.getCurrentIntegration();
			return yield* parseMediaServer(
				"Jellyfin",
				input.rawBody,
				integration.providerSpecifics,
				occurredAt,
				(payload, provider) => findJellyfinShow(payload, provider, host),
			);
		}).pipe(
			Effect.flatMap((result) => captureIntegrationRecords(definitionSlug, result)),
			Effect.map((output) => ({ output })),
		),
});
