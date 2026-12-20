import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { PluginArchiveError, writePluginArchive } from "@ryot-io/plugin-archive";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { assert } from "@ryot-io/testing/assert";
import { objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Layer, Schema } from "effect";

import { loadPluginSource } from "../source.test-support";
import { fixturePackageRoot } from "../test-support";
import { discoverSystemPlugins, indexSystemPlugin } from "./system";

const withRoot = <A, E>(
	run: (root: string) => Effect.Effect<A, E, Layer.Success<typeof compilerPlatformLayer>>,
) =>
	Effect.scoped(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const root = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-system-plugins-" });
			return yield* run(root);
		}),
	);

const writeArchive = Effect.fn("writeArchive")(function* (
	root: string,
	name: string,
	publisher: string,
) {
	const fs = yield* FileSystem.FileSystem;
	const base = fixtureManifest(PluginPackageId.make(`${publisher}/${name}`));
	const manifest = {
		...base,
		metadata: { ...base.metadata, name: { key: `test.${name}` } },
		client: {
			homeView: null,
			exports: {
				card: {
					entry: "client/index.ts",
					kind: "component" as const,
					automaticEntityPresentations: false,
				},
			},
		},
	};
	const source = yield* loadPluginSource(fixturePackageRoot(), manifest);
	const compiledManifest = yield* Schema.decodeEffect(PluginManifest)(source.manifest);
	yield* fs.makeDirectory(`${root}/${publisher}`, { recursive: true });
	yield* fs.writeFile(
		`${root}/${publisher}/${name}.zip`,
		writePluginArchive({
			source: source.source.files,
			ryotRelease: compiledManifest.ryotRelease,
			cache: { ...source, manifest: compiledManifest },
		}),
	);
});

layer(Layer.merge(BunServices.layer, compilerPlatformLayer))((test) => {
	test.effect(
		"uses the shipped index only for the exact archive it validated",
		() =>
			withRoot((root) =>
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					yield* writeArchive(root, "first", "test");
					const entry = yield* indexSystemPlugin(yield* fs.readFile(root + "/test/first.zip"));
					const [first] = yield* discoverSystemPlugins(root, [entry]);
					assert(first && "bytes" in first);
					expect(first.contentHash).toBe(entry.contentHash);
					yield* writeArchive(root, "second", "test");
					yield* fs.rename(root + "/test/second.zip", root + "/test/first.zip");
					const [replaced] = yield* discoverSystemPlugins(root, [entry]);
					assert(replaced && "compiledScripts" in replaced);
					expect(replaced.manifest.metadata.packageId).toBe(PluginPackageId.make("test/second"));
				}),
			),
		testTimeout,
	);
	test.effect(
		"discovers valid archives in sorted publisher and filename order",
		() =>
			withRoot((root) =>
				Effect.gen(function* () {
					yield* writeArchive(root, "zeta", "beta");
					yield* writeArchive(root, "omega", "alpha");
					yield* writeArchive(root, "alpha", "beta");
					const sources = yield* discoverSystemPlugins(root);

					expect(sources.map(({ manifest }) => manifest.metadata.packageId)).toEqual<unknown>([
						"alpha/omega",
						"beta/alpha",
						"beta/zeta",
					]);
					assert(sources[0] && "compiledScripts" in sources[0]);
					expect(sources[0].compiledScripts.map(({ entry }) => entry)).toEqual([
						"backend/automations/fixture.sandbox.ts",
					]);
					expect(sources[0].compiledClient?.hash).toMatch(/^[a-f0-9]{64}$/);
				}),
			),
		testTimeout,
	);

	test.effect(
		"returns no plugins for absent and empty directories",
		() =>
			withRoot((root) =>
				Effect.gen(function* () {
					expect(yield* discoverSystemPlugins(`${root}/absent`)).toEqual([]);
					expect(yield* discoverSystemPlugins(root)).toEqual([]);
				}),
			),
		testTimeout,
	);
	test.effect(
		"rejects duplicate bundled package identities even under different archive filenames",
		() =>
			withRoot((root) =>
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					yield* writeArchive(root, "first", "test");
					yield* fs.writeFile(
						`${root}/test/second.zip`,
						yield* fs.readFile(`${root}/test/first.zip`),
					);
					const result = yield* Effect.result(discoverSystemPlugins(root));
					assert(result._tag === "Failure");
					expect(result.failure).toEqual<unknown>(
						objectContaining({
							_tag: "PluginValidationError",
							issues: [stringContaining("Duplicate bundled package identity")],
						}),
					);
				}),
			),
		testTimeout,
	);

	test.effect(
		"ignores non-archive entries",
		() =>
			withRoot((root) =>
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					yield* fs.writeFileString(`${root}/notes.txt`, "ignored");
					yield* fs.writeFileString(`${root}/loose.zip`, "ignored");
					yield* fs.makeDirectory(`${root}/test/directory.zip`, { recursive: true });
					yield* fs.writeFileString(`${root}/test/notes.txt`, "ignored");

					expect(yield* discoverSystemPlugins(root)).toEqual([]);
				}),
			),
		testTimeout,
	);

	test.effect(
		"fails discovery for a malformed archive",
		() =>
			withRoot((root) =>
				Effect.gen(function* () {
					const fs = yield* FileSystem.FileSystem;
					yield* fs.makeDirectory(`${root}/test`);
					yield* fs.writeFileString(`${root}/test/invalid.zip`, "not a zip");
					const result = yield* Effect.result(discoverSystemPlugins(root));

					assert(result._tag === "Failure");
					expect(result.failure).toBeInstanceOf(PluginArchiveError);
					assert(result.failure instanceof PluginArchiveError);
					expect(result.failure.reason).toBe("malformed-zip");
				}),
			),
		testTimeout,
	);
});
