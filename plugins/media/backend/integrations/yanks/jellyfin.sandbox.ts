import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { scanMediaServer } from "../inventory/media-server";
import { IntegrationWindowOutput, YankInput } from "../schemas";

export default defineOperation({
	input: YankInput,
	name: "jellyfin inventory yank",
	output: IntegrationWindowOutput,
	slug: "integration.jellyfin-inventory",
	run: (input, host) =>
		scanMediaServer("jellyfin", input, host).pipe(Effect.map((output) => ({ output }))),
});
