import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput } from "../shared";
import { findEmbyShow } from "./emby-episode";
import { captureMediaServer } from "./shared";

const definitionSlug = "integration.emby";

export default defineOperation({
	input: SinkInput,
	name: "Emby sink",
	slug: definitionSlug,
	output: IntegrationArtifactOutput,
	run: (input, host, execution) =>
		captureMediaServer(
			definitionSlug,
			{ provider: "Emby", database: "tmdb", findShow: (payload) => findEmbyShow(payload, host) },
			input,
			host,
			execution,
		),
});
