import { ImportPipelineError } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { collectTraktApi, recoverMediaApiTask } from "./api-collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";

export default defineOperation({
	slug: "import.trakt",
	input: MediaSourceInput,
	name: "Collect Trakt API",
	output: MediaSourceOutput,
	run: (input, host) =>
		Effect.gen(function* () {
			const config = yield* host.getPluginConfig({ required: ["traktClientId"] });
			const clientId = config["traktClientId"];
			if (typeof clientId !== "string" || !clientId) {
				return yield* new ImportPipelineError({ message: "Trakt importer is not configured" });
			}
			return yield* collectTraktApi(input, clientId, host).pipe(
				Effect.catch((error) => recoverMediaApiTask(input, error, "Trakt")),
			);
		}).pipe(Effect.map((output) => ({ output }))),
});
