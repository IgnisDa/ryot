import { executionStartedAt } from "@ryot-app/plugin-backend-sdk/core";
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineActivity, defineManifest } from "@ryot-app/plugin-backend-sdk/workflow";

import { captureIntegrationRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput } from "../shared";
import { findEmbyShow } from "./emby-episode";
import { parseMediaServer } from "./shared";

export const manifest = defineManifest({
	kind: "script",
	activity: true,
	name: "Emby sink",
	slug: "integration.emby",
});

export default defineActivity({
	manifest,
	input: SinkInput,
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
			Effect.flatMap((result) => captureIntegrationRecords(manifest.slug, result)),
			Effect.map((output) => ({ output })),
		),
});
