import { BunServices } from "@effect/platform-bun";
import { declarePluginManifest } from "@ryot-app/cli/declare";
import { Effect } from "effect";

export const declaredManifest = await Effect.runPromise(
	declarePluginManifest(new URL("../", import.meta.url).pathname).pipe(
		Effect.provide(BunServices.layer),
	),
);
