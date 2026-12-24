import { httpFailureResponse } from "@ryot-io/plugin-backend-sdk/core";
import { ImportPipelineError } from "@ryot-io/plugin-backend-sdk/imports";
import { defineOperation, OperationRejectedError } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { catalogMessage } from "../../shared/messages.generated";
import { ownServiceFailure } from "../lib/service-failure";
import { collectTraktApi, recoverMediaApiTask } from "./api-collection";
import { MediaSourceInput, MediaSourceOutput } from "./collection-schemas";

const failureMessage = (status: number, headers: Readonly<Record<string, string>>) => {
	if (status === 401 || headers["x-private-user"] === "true") {
		return catalogMessage("import-failure.trakt-private");
	}
	if (status === 403) {
		return catalogMessage("import-failure.trakt-refused");
	}
	return status === 404
		? catalogMessage("import-failure.trakt-missing")
		: catalogMessage("service-failure.trouble", { service: "Trakt" });
};

const traktFailure = (service: string, error: unknown) => {
	const response = httpFailureResponse(error);
	return response === undefined
		? ownServiceFailure(service, error)
		: new OperationRejectedError({ reason: failureMessage(response.status, response.headers) });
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
