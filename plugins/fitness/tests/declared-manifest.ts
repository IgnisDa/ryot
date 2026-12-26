import { BunServices } from "@effect/platform-bun";
import { declarePluginManifest } from "@ryot-io/cli/declare";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { Effect } from "effect";

export const declaredManifest = {
	...(await Effect.runPromise(
		declarePluginManifest(new URL("../", import.meta.url).pathname).pipe(
			Effect.provide(BunServices.layer),
		),
	)),
	ryotRelease: WORKSPACE_VERSION,
};
