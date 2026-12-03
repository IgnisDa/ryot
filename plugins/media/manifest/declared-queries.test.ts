import { expect, it } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { declarePluginManifest } from "@ryot-app/cli/declare";
import { validateDefinitionSet } from "@ryot-app/definitions/definition-set";
import { kernelDefinitionSource } from "@ryot-app/definitions/kernel-definitions";
import { Effect } from "effect";

const plugins = await Effect.runPromise(
	Effect.forEach(
		[
			["media-owner", "@ryot-app/media-plugin"],
			["fitness-owner", "@ryot-app/fitness-plugin"],
			["fixture-owner", "@ryot-app/fixture-plugin"],
		] as const,
		([id, specifier]) =>
			declarePluginManifest(new URL("..", import.meta.resolve(specifier)).pathname).pipe(
				Effect.map((manifest) => ({
					id,
					scope: "system" as const,
					manifest: { ...manifest, scripts: [] },
				})),
			),
	).pipe(Effect.provide(BunServices.layer)),
);

it("accepts every declared Media and Fitness query through complete system ingestion", () => {
	expect(() => validateDefinitionSet(kernelDefinitionSource(), plugins)).not.toThrow();
});
