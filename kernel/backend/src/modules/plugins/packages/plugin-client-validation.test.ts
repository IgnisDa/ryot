import { expect } from "bun:test";

import { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { readPluginArchive, writePluginArchive } from "@ryot-io/plugin-archive";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import {
	clientArtifactFile,
	clientArtifactMetadata,
	clientDeclarationHash,
} from "@ryot-io/plugin-client-contract";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { loadPluginSource, normalizeInMemorySource, withCatalogs } from "../source.test-support";
import { fixturePackageRoot } from "../test-support";
import { cachedPluginPackage } from "./pipeline";

const manifest = () => ({
	...fixtureManifest(),
	client: {
		homeView: null,
		exports: {
			card: {
				entry: "client/card.tsx",
				kind: "component" as const,
				automaticEntityPresentations: false,
			},
		},
	},
});

layer(compilerPlatformLayer)((test) => {
	test.effect(
		"preserves BOM-prefixed compiled JavaScript from archive through ingestion",
		() =>
			Effect.gen(function* () {
				const pluginManifest = {
					...fixtureManifest(),
					client: manifest().client,
				} satisfies PluginManifest;
				const clientEntry = pluginManifest.client;
				assert(clientEntry);
				const source = yield* loadPluginSource(fixturePackageRoot(), pluginManifest);
				const compiledManifest = yield* Schema.decodeEffect(PluginManifest)(source.manifest);
				const compiledClient = source.compiledClient;
				expect(compiledClient).toBeDefined();
				if (!compiledClient) {
					return;
				}
				const files = compiledClient.files.map((file) => {
					if (file.name !== "module.js") {
						return file;
					}
					return clientArtifactFile({
						path: file.name,
						contentType: file.contentType,
						bytes: new TextEncoder().encode("\ufeffexport {};\n"),
					});
				});
				const artifact = {
					...clientArtifactMetadata(pluginManifest.metadata.packageId, files, {
						imports: [],
						clientDeclarationHash: clientDeclarationHash(clientEntry),
					}),
					files,
				};
				const compiledScripts = source.compiledScripts.map((script) => ({
					...script,
					javascript: `\ufeff${script.javascript}`,
				}));
				const archive = writePluginArchive({
					source: source.source.files,
					ryotRelease: compiledManifest.ryotRelease,
					cache: {
						...source,
						compiledScripts,
						compiledClient: artifact,
						manifest: compiledManifest,
					},
				});
				const decoded = yield* cachedPluginPackage(
					yield* readPluginArchive(archive, WORKSPACE_VERSION),
				);
				const normalized = yield* normalizeInMemorySource(decoded);
				expect(normalized.compiledClient).toEqual(artifact);
				expect(normalized.compiledScripts).toEqual(compiledScripts);
			}),
		testTimeout,
	);

	test.effect(
		"rejects a client manifest without its precompiled client artifact",
		() =>
			Effect.gen(function* () {
				const pluginManifest = {
					...fixtureManifest(),
					client: manifest().client,
				} satisfies PluginManifest;
				const source = yield* loadPluginSource(fixturePackageRoot(), pluginManifest);
				const error = yield* Effect.flip(
					normalizeInMemorySource(
						withCatalogs({ manifest: source.manifest, compiledScripts: source.compiledScripts }),
					),
				);

				expect(error.issues).toEqual([
					"Plugin client manifest is missing its compiled client artifact",
				]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects a precompiled client artifact with an invalid content hash",
		() =>
			Effect.gen(function* () {
				const pluginManifest = {
					...fixtureManifest(),
					client: manifest().client,
				} satisfies PluginManifest;
				const source = yield* loadPluginSource(fixturePackageRoot(), pluginManifest);
				const compiledClient = source.compiledClient;
				expect(compiledClient).toBeDefined();
				if (!compiledClient) {
					return;
				}
				const error = yield* Effect.flip(
					normalizeInMemorySource({
						...source,
						compiledClient: { ...compiledClient, hash: "0".repeat(64) },
					}),
				);

				expect(error.issues).toEqual(["Plugin compiled client artifact content hash is invalid"]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects invalid UTF-8 compiled client JavaScript with a valid artifact hash",
		() =>
			Effect.gen(function* () {
				const pluginManifest = {
					...fixtureManifest(),
					client: manifest().client,
				} satisfies PluginManifest;
				const clientEntry = pluginManifest.client;
				assert(clientEntry);
				const source = yield* loadPluginSource(fixturePackageRoot(), pluginManifest);
				const compiledClient = source.compiledClient;
				expect(compiledClient).toBeDefined();
				if (!compiledClient) {
					return;
				}
				const files = compiledClient.files.map((file) =>
					file.name === "module.js"
						? clientArtifactFile({
								path: file.name,
								contentType: file.contentType,
								bytes: new Uint8Array([0xff]),
							})
						: file,
				);
				const artifact = {
					...clientArtifactMetadata(pluginManifest.metadata.packageId, files, {
						imports: [],
						clientDeclarationHash: clientDeclarationHash(clientEntry),
					}),
					files,
				};
				const error = yield* normalizeInMemorySource({ ...source, compiledClient: artifact }).pipe(
					Effect.flip,
				);
				expect(error.issues).toContain(
					"Plugin compiled client artifact file is invalid: module.js",
				);
			}),
		testTimeout,
	);
});
