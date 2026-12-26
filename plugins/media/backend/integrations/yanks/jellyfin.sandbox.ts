import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { ownServiceFailure } from "../../lib/service-failure";
import { scanMediaServer } from "../inventory/media-server";
import { IntegrationWindowOutput, YankInput } from "../schemas";

export default defineOperation({
	input: YankInput,
	name: "jellyfin inventory yank",
	output: IntegrationWindowOutput,
	slug: "integration.jellyfin-inventory",
	run: (input, host) =>
		scanMediaServer("jellyfin", input, host).pipe(
			Effect.mapBoth({
				onSuccess: (output) => ({ output }),
				onFailure: (error) => ownServiceFailure("Jellyfin", error),
			}),
		),
});
