import { executionStartedAt } from "@ryot-io/plugin-backend-sdk/core";
import { readWebhookDelivery } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { captureSinkRecords } from "../artifacts";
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
		captureSinkRecords(
			definitionSlug,
			input,
			Effect.gen(function* () {
				const delivery = yield* readWebhookDelivery;
				const occurredAt = yield* executionStartedAt(execution);
				const integration = yield* host.getCurrentIntegration();
				return yield* parseMediaServer(
					"Jellyfin",
					delivery.rawBody,
					integration.providerSpecifics,
					occurredAt,
					(payload, provider) => findJellyfinShow(payload, provider, host),
				);
			}),
		),
});
