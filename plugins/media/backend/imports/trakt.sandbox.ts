import { httpFailureResponse } from "@ryot-io/plugin-backend-sdk/core";
import { ImportPipelineError } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation, OperationRejectedError } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { ownServiceFailure } from "../lib/service-failure";
import { collectTraktApi, recoverMediaApiTask } from "./api-collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";

const refusalOfStatus = new Map([
	[401, catalogMessage("import-failure.trakt-private")],
	[404, catalogMessage("import-failure.trakt-missing")],
]);

const traktFailure = (service: string, error: unknown) => {
	const status = httpFailureResponse(error)?.status;
	const reason =
		refusalOfStatus.get(status ?? 0) ??
		(status === undefined ? undefined : catalogMessage("service-failure.trouble", { service }));
	return reason === undefined
		? ownServiceFailure(service, error)
		: new OperationRejectedError({ reason });
};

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
				Effect.catch((error) => recoverMediaApiTask(input, error, "Trakt", traktFailure)),
			);
		}).pipe(Effect.map((output) => ({ output }))),
});
