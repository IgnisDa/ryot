import { executionStartedAt } from "@ryot-io/plugin-backend-sdk/core";
import { readWebhookDelivery } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { captureSinkRecords } from "../artifacts";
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
		captureSinkRecords(
			definitionSlug,
			input,
			Effect.gen(function* () {
				const delivery = yield* readWebhookDelivery;
				const occurredAt = yield* executionStartedAt(execution);
				const integration = yield* host.getCurrentIntegration();
				return yield* parseMediaServer(
					"Emby",
					delivery.rawBody,
					integration.providerSpecifics,
					occurredAt,
					(payload) => findEmbyShow(payload, host),
				);
			}),
		),
});
