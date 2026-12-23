import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput } from "../shared";
import { findJellyfinTvdbShow } from "./jellyfin-episode";
import { captureMediaServer } from "./shared";

const definitionSlug = "integration.jellyfin-sink-tvdb";

export default defineOperation({
	input: SinkInput,
	slug: definitionSlug,
	name: "Jellyfin sink with TVDB",
	output: IntegrationArtifactOutput,
	run: (input, host, execution) =>
		captureMediaServer(
			definitionSlug,
			{
				database: "tvdb",
				provider: "Jellyfin",
				findShow: (payload) => findJellyfinTvdbShow(payload, host),
			},
			input,
			host,
			execution,
		),
});
