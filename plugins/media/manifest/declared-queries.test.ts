import { expect, it } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { declarePluginManifest } from "@ryot-io/cli/declare";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { validateDefinitionSet } from "@ryot-io/definitions/definition-set";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { Effect } from "effect";

const plugins = await Effect.runPromise(
	Effect.forEach(
		[
			["media-owner", "@ryot-io/media-plugin"],
			["fitness-owner", "@ryot-io/fitness-plugin"],
			["fixture-owner", "@ryot-io/fixture-plugin"],
		] as const,
		([id, specifier]) =>
			declarePluginManifest(new URL("..", import.meta.resolve(specifier)).pathname).pipe(
				Effect.map((manifest) => ({
					id,
					scope: "system" as const,
					manifest: { ...manifest, scripts: [], ryotRelease: WORKSPACE_VERSION },
				})),
			),
	).pipe(Effect.provide(BunServices.layer)),
);

it("accepts every declared Media and Fitness query through complete system ingestion", () => {
	expect(() => validateDefinitionSet(kernelDefinitionSource(), plugins)).not.toThrow();
});
