import { defineOperation, reject } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { collectMediaJsonRecords, normalizeMediaRecords } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptSpotifyStreamingHistory, isSpotifyStreamingHistory } from "./spotify";

export default defineOperation({
	slug: "import.spotify",
	input: MediaSourceInput,
	output: MediaSourceOutput,
	name: "Collect Spotify history",
	run: (input) =>
		collectMediaJsonRecords(input, "uploadToken", (raw, itemIndex) => {
			const name = input.entry?.name ?? "history.json";
			return isSpotifyStreamingHistory([raw])
				? Effect.succeed({
						records: normalizeMediaRecords(
							adaptSpotifyStreamingHistory([{ name, rows: [raw] }]),
							itemIndex,
							"spotify",
						),
					})
				: reject(catalogMessage("import-failure.unrecognized-file", { file: name }));
		}).pipe(Effect.map((output) => ({ output }))),
});
