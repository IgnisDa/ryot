import { describe, expect } from "bun:test";

import type { PluginScript } from "@ryot-io/contract/modules/plugins/manifest";
import { PLUGIN_ARCHIVE_LIMITS } from "@ryot-io/plugin-archive";
import { declarationFragment } from "@ryot-io/plugin-backend-sdk/declaration";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { assert } from "@ryot-io/testing/assert";
import { it } from "@voila.dev/effect-bun-test";
import { Context, Effect, Schema } from "effect";

import { buildPluginSource } from "./build";
import { PluginBuildFailure } from "./diagnostics";
import { PluginBackendCompiler, PluginClientCompiler, PluginDeclarer } from "./ports";

const encoder = new TextEncoder();

const manifest = {
	crons: [],
	savedViews: [],
	entitySchemas: [],
	signalSchemas: [],
	userBootstrap: [],
	httpRateLimits: [],
	relationshipSchemas: [],
	configSchema: { fields: {}, unknownKeys: "strict" },
	metadata: {
		icon: "test",
		version: "1.0.0",
		packageId: "test/build",
		name: { key: "plugin.name" },
		description: { key: "plugin.description" },
	},
};

const entry = "backend/main.sandbox.ts";

const script: PluginScript = {
	entry,
	slug: "main",
	name: "Main",
	capabilities: [],
	kind: "operation",
	runtimeImports: [],
	oauthConnectionFields: [],
	executableDependencies: [],
	requiredPluginConfigKeys: [],
	optionalPluginConfigKeys: [],
};

const main = defineOperation({
	slug: "main",
	name: "Main",
	output: Schema.String,
	input: Schema.Struct({}),
	run: () => Effect.succeed({ output: "" }),
});

const tree = (files: Readonly<Record<string, string>>) =>
	Object.fromEntries(
		Object.entries({
			[entry]: "export default {};",
			"shared/messages/fr.json": '{ "plugin.name": "Test de build" }',
			"shared/plugin.ts": 'export const description = "plugin.description";',
			"manifest/plugin.ts": 'export default { metadata: { name: catalogMessage("plugin.name") } };',
			"shared/messages/en.json":
				'{ "plugin.name": "Build test", "plugin.description": "A plugin." }',
			...files,
		}).map(([path, contents]) => [path, encoder.encode(contents)]),
	);

const ports = (declaredManifest: unknown = manifest, declared: Array<string> = []) =>
	Context.make(
		PluginBackendCompiler,
		PluginBackendCompiler.of({
			compile: () =>
				Effect.succeed({
					scripts: [script],
					compiledScripts: [{ entry, javascript: "export default {};" }],
					manifestModule: { runtimeImports: [], javascript: "export default {};" },
				}),
		}),
	).pipe(
		Context.add(
			PluginClientCompiler,
			PluginClientCompiler.of({ compile: () => Effect.die("The plugin declares no client") }),
		),
		Context.add(
			PluginDeclarer,
			PluginDeclarer.of({
				declare: (declaring) =>
					Effect.sync(() => {
						declared.push(declaring);
						return declarationFragment(declaring === entry ? main : declaredManifest);
					}),
			}),
		),
	);

describe("buildPluginSource", () => {
	it.effect("builds the manifest, scripts and catalogs of a source tree", () =>
		Effect.gen(function* () {
			const built = yield* buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
				Effect.provide(ports()),
			);
			expect(built.manifest).toMatchObject({ scripts: [script], ryotRelease: "11.0.0" });
			expect(built.compiledScripts).toEqual([{ entry, javascript: "export default {};" }]);
			expect(Object.keys(built.catalogs)).toEqual(["en", "fr", "en-XA"]);
			expect(built.compiledClient).toBeUndefined();
			expect(built.warnings).toMatchObject([
				{
					phase: "messages",
					severity: "warning",
					code: "missing-translation",
					file: "shared/messages/fr.json",
				},
			]);
		}),
	);

	it.effect("rejects a source tree before compiling it", () =>
		Effect.gen(function* () {
			const files = tree({ "notes.md": "", "backend/main.test.ts": "" });
			const invalid = yield* Effect.flip(
				buildPluginSource({ tree: files, ryotRelease: "11.0.0" }).pipe(Effect.provide(ports())),
			);
			assert(invalid instanceof PluginBuildFailure);
			expect(invalid.diagnostics.map(({ code, file, phase }) => [phase, code, file])).toEqual([
				["source", "source-path-invalid", "backend/main.test.ts"],
				["source", "source-path-invalid", "notes.md"],
			]);
			const { "manifest/plugin.ts": _manifest, ...withoutManifest } = tree({});
			const missing = yield* Effect.flip(
				buildPluginSource({ tree: withoutManifest, ryotRelease: "11.0.0" }).pipe(
					Effect.provide(ports()),
				),
			);
			assert(missing instanceof PluginBuildFailure);
			expect(missing.diagnostics).toMatchObject([{ phase: "source", code: "missing-manifest" }]);
		}),
	);

	it.effect("fails on catalog keys no source references", () =>
		Effect.gen(function* () {
			const failure = yield* Effect.flip(
				buildPluginSource({
					ryotRelease: "11.0.0",
					tree: tree({ "shared/plugin.ts": "export const unused = true;" }),
				}).pipe(Effect.provide(ports())),
			);
			assert(failure instanceof PluginBuildFailure);
			expect(failure.diagnostics).toMatchObject([
				{
					phase: "messages",
					code: "unused-key",
					file: "shared/messages/en.json",
					message: "plugin.description: Key is not referenced by any scanned source",
				},
			]);
		}),
	);

	it.effect("runs the checks that need the declared manifest and its scripts", () =>
		Effect.gen(function* () {
			const misplaced = yield* Effect.flip(
				buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
					Effect.provide(
						ports({
							...manifest,
							client: {
								homeView: null,
								exports: {
									home: {
										kind: "component",
										entry: "client/home.tsx",
										automaticEntityPresentations: false,
									},
								},
							},
						}),
					),
				),
			);
			assert(misplaced instanceof PluginBuildFailure);
			expect(misplaced.diagnostics).toMatchObject([
				{ phase: "validate", file: "client/home.tsx", code: "client-entry-misplaced" },
			]);
			const unnamed = yield* Effect.flip(
				buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
					Effect.provide(
						ports({
							...manifest,
							metadata: { ...manifest.metadata, name: { key: "plugin.missing" } },
						}),
					),
				),
			);
			assert(unnamed instanceof PluginBuildFailure);
			expect(unnamed.diagnostics).toMatchObject([
				{ file: "manifest", phase: "messages", code: "unknown-key" },
			]);
		}),
	);

	it.effect("bounds the declarations' bytes in total as each arrives", () =>
		Effect.gen(function* () {
			const declared: Array<string> = [];
			const failure = yield* Effect.flip(
				buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
					Effect.provide(
						ports(
							{ ...manifest, padding: "x".repeat(PLUGIN_ARCHIVE_LIMITS.maxManifestBytes) },
							declared,
						),
					),
				),
			);
			assert(failure instanceof PluginBuildFailure);
			expect(failure.diagnostics).toMatchObject([
				{ phase: "declare", file: "manifest/plugin.ts", code: "declarations-bytes-exceeded" },
			]);
			expect(declared).toEqual(["manifest/plugin.ts"]);
		}),
	);
});
