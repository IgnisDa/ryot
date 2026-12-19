import { executionStartedAt } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { captureIntegrationRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput } from "../shared";
import { findEmbyShow } from "./emby-episode";
import { parseMediaServer } from "./shared";

const definitionSlug = "integration.emby";

export default defineOperation({
	input: SinkInput,
	name: "Emby sink",
	slug: definitionSlug,
	output: IntegrationArtifactOutput,
	run: (input, host, execution) =>
		Effect.gen(function* () {
			if ("ingestionConfirmation" in input) {
				return { failures: [], entityGroups: [] };
			}
			const occurredAt = yield* executionStartedAt(execution);
			const integration = yield* host.getCurrentIntegration();
			return yield* parseMediaServer(
				"Emby",
				input.rawBody,
				integration.providerSpecifics,
				occurredAt,
				(payload) => findEmbyShow(payload, host),
			);
		}).pipe(
			Effect.flatMap((result) => captureIntegrationRecords(definitionSlug, result)),
			Effect.map((output) => ({ output })),
		),
});
