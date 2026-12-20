import { executionStartedAt } from "@ryot-io/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { captureIntegrationRecords } from "../artifacts";
import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput } from "../shared";
import { parsePlayback } from "./playback";

const definitionSlug = "integration.kodi";

export const parseKodi = (rawBody: string, occurredAt: string) =>
	parsePlayback({ rawBody, occurredAt, provider: "Kodi", consumedOn: () => "Kodi" });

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
