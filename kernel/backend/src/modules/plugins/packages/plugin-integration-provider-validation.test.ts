import { expect } from "bun:test";

import { fixtureManifest } from "@ryot-app/contract/testing";
import { assert } from "@ryot-app/testing/assert";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import {
	validateIntegrationProviderSettingsSchemas,
	validatePluginExecutableScripts,
	validatePluginManifestReferences,
} from "./validation";

it.effect(
	"rejects an integration provider whose settingsSchema declares no properties",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const error = yield* Effect.flip(
				validateIntegrationProviderSettingsSchemas({
					...manifest,
					integrationProviders: [
						{
							lot: "yank",
							slug: "lambda",
							name: { key: "test.lambda" },
							settingsSchema: { fields: {} },
							scriptSlug: "fixture.automation",
							description: { key: "test.lambda-yank" },
						},
					],
				}),
			);

			expect(error.issues.join("; ")).toMatch(
				/Integration provider lambda in plugin test\/fixture/,
			);
		}),
	testTimeout,
);

it.effect(
	"rejects an integration provider settings field that shadows a common one",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const error = yield* Effect.flip(
				validateIntegrationProviderSettingsSchemas({
					...manifest,
					integrationProviders: [
						{
							lot: "yank",
							slug: "lambda",
							name: { key: "test.lambda" },
							scriptSlug: "fixture.automation",
							description: { key: "test.lambda-yank" },
							settingsSchema: {
								fields: {
									isDisabled: {
										type: "boolean",
										description: "Disabled",
										label: { key: "test.disabled" },
									},
								},
							},
						},
					],
				}),
			);

			expect(error.issues.join("; ")).toMatch(/declares reserved settings field: isDisabled/);
		}),
	testTimeout,
);

it.effect(
	"requires non-push integration providers to reference workflow scripts",
	() =>
		Effect.gen(function* () {
			const manifest = fixtureManifest();
			const script = manifest.scripts[0];
			assert(script);
			const {
				automationType: _automationType,
				inputProjection: _inputProjection,
				...common
			} = script;
			const withProvider = (scriptSlug: string) => ({
				...manifest,
				hooks: [],
				signalSchemas: [],
				scripts: [
					...manifest.scripts,
					{ ...common, name: "Sink", slug: "integration.sink", kind: "operation" as const },
					{
						...common,
						name: "Workflow",
						kind: "workflow" as const,
						capabilities: [] as const,
						slug: "integration.workflow",
					},
				],
				integrationProviders: [
					{
						scriptSlug,
						slug: "lambda_sink",
						lot: "sink" as const,
						name: { key: "test.lambda-sink" },
						description: { key: "test.lambda-sink" },
						settingsSchema: {
							fields: {
								username: {
									description: "User",
									type: "string" as const,
									label: { key: "test.user" },
								},
							},
						},
					},
				],
			});

			for (const slug of ["fixture.automation", "integration.sink"]) {
				const error = yield* Effect.flip(validatePluginManifestReferences(withProvider(slug)));
				expect(error.issues.join("; ")).toContain(
					`Integration provider lambda_sink script ${slug} must be a workflow script`,
				);
			}
			const valid = withProvider("integration.workflow");
			yield* validatePluginManifestReferences(valid);
			yield* validatePluginExecutableScripts({
				manifest: valid,
				scripts: [{ slug: "integration.workflow", metadata: { kind: "workflow" } }],
			});
			for (const scripts of [
				[],
				[{ slug: "integration.workflow", metadata: { kind: "operation" as const } }],
			]) {
				const error = yield* Effect.flip(
					validatePluginExecutableScripts({ scripts, manifest: valid }),
				);
				expect(error.issues.join("; ")).toMatch(/Integration provider lambda_sink/);
			}
		}),
	testTimeout,
);
