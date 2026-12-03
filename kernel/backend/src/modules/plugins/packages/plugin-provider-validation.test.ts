import { expect } from "bun:test";

import { fixtureManifest } from "@ryot-app/contract/testing";
import { assert } from "@ryot-app/testing/assert";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Cause, Effect, Exit, Option } from "effect";

import { decodePluginManifest } from "./validation";

const providerManifest = () => {
	const manifest = fixtureManifest();
	const script = manifest.scripts[0];
	assert(script);
	const { automationType: _automationType, inputProjection: _inputProjection, ...common } = script;
	const provider = {
		...common,
		name: "fixture-provider",
		slug: "fixture-provider",
		kind: "provider" as const,
		providerOperations: ["details"] as const,
	};
	return {
		...manifest,
		scripts: [...manifest.scripts, provider],
		providers: [
			{
				slug: "fixture-provider",
				information: { source: "fixture" },
				name: { key: "test.fixture-provider" },
				rootEntitySchemaSlug: "fixture-entity",
			},
		],
	};
};

it.effect(
	"accepts descriptive providers and generated operation bindings",
	() =>
		Effect.gen(function* () {
			const decoded = yield* decodePluginManifest(providerManifest());
			expect(decoded.providers[0]).toMatchObject({
				slug: "fixture-provider",
				rootEntitySchemaSlug: "fixture-entity",
			});
		}),
	testTimeout,
);

it.effect(
	"rejects unknown providers, missing provider scripts, and providers without details",
	() => {
		const manifest = providerManifest();
		const provider = manifest.providers[0];
		assert(provider);
		const script = manifest.scripts.find((candidate) => candidate.kind === "provider");
		assert(script);
		const cases = [
			{ ...manifest, providers: [] },
			{ ...manifest, scripts: manifest.scripts.filter(({ slug }) => slug !== script.slug) },
			{ ...manifest, scripts: [...manifest.scripts, { ...script, slug: "other-provider" }] },
		];
		return Effect.forEach(cases, (candidate) =>
			Effect.gen(function* () {
				const exit = yield* Effect.exit(decodePluginManifest(candidate));
				assert(Exit.isFailure(exit));
				const failure = Cause.findErrorOption(exit.cause);
				assert(Option.isSome(failure));
				expect(failure.value._tag).toBe("PluginValidationError");
				expect(failure.value.issues.join("; ")).toContain(
					"Expected valid plugin config, provider, and script references",
				);
			}),
		);
	},
	testTimeout,
);
