import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

import { IntegrationArtifactOutput } from "../schemas";
import { SinkInput } from "../shared";
import { findJellyfinTmdbShow } from "./jellyfin-episode";
import { captureMediaServer } from "./shared";

const definitionSlug = "integration.jellyfin-sink-tmdb";

export default defineOperation({
	input: SinkInput,
	slug: definitionSlug,
	name: "Jellyfin sink with TMDB",
	output: IntegrationArtifactOutput,
	run: (input, host, execution) =>
		captureMediaServer(
			definitionSlug,
			{
				database: "tmdb",
				provider: "Jellyfin",
				findShow: (payload) => findJellyfinTmdbShow(payload, host),
			},
			input,
			host,
			execution,
		),
});
