import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { collectMediaXml } from "./collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";
import { adaptMyanimelistExports } from "./myanimelist";

export default defineOperation({
	input: MediaSourceInput,
	output: MediaSourceOutput,
	slug: "import.myanimelist",
	name: "Collect MyAnimeList export",
	run: (input) =>
		collectMediaXml(input, (xml) =>
			adaptMyanimelistExports({
				importedAt: input.importedAt,
				...(input.fileIndex === 0 ? { animeXml: xml } : { mangaXml: xml }),
			}),
		).pipe(Effect.map((output) => ({ output }))),
});
