import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import {
	PLUGIN_DEPENDENCY_LIMITS,
	type PluginScript,
} from "@ryot-io/contract/modules/plugins/manifest";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { PLUGIN_ARCHIVE_LIMITS } from "@ryot-io/plugin-archive";
import { declarationFragment } from "@ryot-io/plugin-backend-sdk/declaration";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { assert } from "@ryot-io/testing/assert";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Schema } from "effect";

import { buildPluginSource } from "./build";
import { PluginBuildFailure } from "./diagnostics";
import { bunPluginSourceLinter, PLUGIN_LINT_LIMITS } from "./lint";
import {
	PluginBackendCompiler,
	PluginClientCompiler,
	PluginDeclarer,
	type PluginDependencySource,
	PluginDependencySources,
} from "./ports";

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

const ports = (
	declaredManifest: unknown = manifest,
	declared: Array<string> = [],
	client: {
		readonly compile?: PluginClientCompiler["Service"]["compile"];
		readonly resolve?: PluginDependencySources["Service"]["resolve"];
	} = {},
) =>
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
			PluginClientCompiler.of({
				compile: client.compile ?? (() => Effect.die("The plugin declares no client")),
			}),
		),
		Context.add(
			PluginDependencySources,
			PluginDependencySources.of({
				resolve: client.resolve ?? (() => Effect.die("The build resolves no dependencies")),
			}),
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

const extensionManifest = {
	...manifest,
	dependencies: {
		media: { scope: "system", packageId: "ryot/media" },
		tracker: { scope: "user", packageId: "alice/tracker" },
	} as const,
	client: {
		homeView: null,
		exports: {
			home: {
				kind: "component",
				entry: "client/entries/home.tsx",
				automaticEntityPresentations: false,
			},
		},
	},
};

const compiledClient = {
	files: [],
	imports: [],
	hash: "hash",
	clientDeclarationHash: "declaration",
	packageId: PluginPackageId.make("test/build"),
};

const cardSource = "export default function Card() { return null; }";
const mediaCatalog = '{ "card.title": "Card" }';
const trackerCatalog = '{ "plugin.name": "Tracker" }';

const dependencySource = (catalog: string) => ({
	exports: {
		card: {
			kind: "component" as const,
			entry: "client/entries/card.tsx",
			automaticEntityPresentations: false,
		},
	},
	files: {
		"shared/messages/en.json": encoder.encode(catalog),
		"client/entries/card.tsx": encoder.encode(cardSource),
		"backend/main.sandbox.ts": encoder.encode("export default {};"),
	},
});

const trackerSource = {
	exports: {},
	files: { "shared/messages/en.json": encoder.encode(trackerCatalog) },
};

const trackerReference = extensionManifest.dependencies.tracker;

/** A dependency whose staged sources and generated catalog module come to at least `bytes`. */
const paddedSource = (bytes: number) => ({
	exports: {},
	files: {
		"client/styles.css": new Uint8Array(bytes),
		"shared/messages/en.json": encoder.encode("{}"),
		"client/padding.ts": encoder.encode(`//${"x".repeat(Math.max(0, bytes - 2))}`),
	},
});

const linted = (limits: typeof PLUGIN_LINT_LIMITS) =>
	layer(
		Layer.mergeAll(
			BunServices.layer,
			bunPluginSourceLinter(limits).pipe(Layer.provide(BunServices.layer)),
		),
		{ excludeTestServices: true },
	);

linted(PLUGIN_LINT_LIMITS)("buildPluginSource", (it) => {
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

	it.effect("compiles the client against each dependency's sources, exports and catalog", () =>
		Effect.gen(function* () {
			const requested: Array<unknown> = [];
			const compiled: Array<unknown> = [];
			yield* buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
				Effect.provide(
					ports(extensionManifest, [], {
						compile: (input) =>
							Effect.sync(() => {
								compiled.push(input.dependencySources);
								return compiledClient;
							}),
						resolve: (reference) =>
							Effect.sync(() => {
								requested.push(reference);
								return reference.packageId === "ryot/media"
									? dependencySource(mediaCatalog)
									: trackerSource;
							}),
					}),
				),
			);
			expect(requested).toEqual(Object.values(extensionManifest.dependencies));
			expect(compiled).toEqual([
				{
					tracker: {
						files: {},
						exports: {},
						catalog: { "plugin.name": [{ type: 0, value: "Tracker" }] },
					},
					media: {
						catalog: { "card.title": [{ type: 0, value: "Card" }] },
						files: { "client/entries/card.tsx": encoder.encode(cardSource) },
						exports: { card: { kind: "component", entry: "client/entries/card.tsx" } },
					},
				},
			]);
		}),
	);

	it.effect("resolves each package once for every alias that names it", () =>
		Effect.gen(function* () {
			const requested: Array<unknown> = [];
			const compiled: Array<unknown> = [];
			const media = { scope: "system", packageId: "ryot/media" } as const;
			const dependencies = Object.fromEntries(
				Array.from({ length: PLUGIN_DEPENDENCY_LIMITS.count - 1 }, (_, index) => [
					`media-${index}`,
					media,
				]),
			);
			yield* buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
				Effect.provide(
					ports(
						{ ...extensionManifest, dependencies: { ...dependencies, tracker: trackerReference } },
						[],
						{
							compile: (input) =>
								Effect.sync(() => {
									compiled.push(Object.keys(input.dependencySources));
									return compiledClient;
								}),
							resolve: (reference) =>
								Effect.sync(() => {
									requested.push(reference);
									return reference.packageId === media.packageId
										? dependencySource(mediaCatalog)
										: trackerSource;
								}),
						},
					),
				),
			);
			expect(requested).toEqual([media, trackerReference]);
			expect(compiled).toEqual([[...Object.keys(dependencies), "tracker"]]);
		}),
	);

	it.effect("reports each dependency the build cannot use", () =>
		Effect.gen(function* () {
			const failure = yield* Effect.flip(
				buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
					Effect.provide(
						ports(
							{
								...extensionManifest,
								dependencies: {
									...extensionManifest.dependencies,
									large: { scope: "user", packageId: "alice/large" },
								},
							},
							[],
							{
								compile: () => Effect.die("An unusable dependency reached the client compiler"),
								resolve: ({ packageId }) =>
									Effect.succeed(
										new Map<string, PluginDependencySource>([
											["ryot/media", dependencySource("{")],
											["alice/large", paddedSource(PLUGIN_DEPENDENCY_LIMITS.sourceBytes)],
										]).get(packageId),
									),
							},
						),
					),
				),
			);
			assert(failure instanceof PluginBuildFailure);
			expect(failure.diagnostics).toEqual([
				{
					phase: "validate",
					severity: "error",
					code: "dependency-catalog-invalid",
					message: 'Dependency "media" (system ryot/media) has an invalid message catalog',
				},
				{
					phase: "validate",
					severity: "error",
					code: "dependency-unavailable",
					message:
						'Dependency "tracker" (user alice/tracker) is not an active plugin available to this build',
				},
				{
					phase: "validate",
					severity: "error",
					code: "dependency-too-large",
					message: `Dependency "large" (user alice/large) has more than ${PLUGIN_DEPENDENCY_LIMITS.sourceBytes} bytes of TypeScript sources and messages`,
				},
			]);
		}),
	);

	it.effect("stops resolving once the dependencies exceed the total source limit", () =>
		Effect.gen(function* () {
			const requested: Array<string> = [];
			const half = Math.floor(PLUGIN_DEPENDENCY_LIMITS.sourceBytes / 2);
			const sizes = [PLUGIN_DEPENDENCY_LIMITS.sourceBytes - half, half, half, half, half];
			const failure = yield* Effect.flip(
				buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
					Effect.provide(
						ports(
							{
								...extensionManifest,
								dependencies: Object.fromEntries(
									sizes.map((_, index) => [
										`library-${index}`,
										{ scope: "user", packageId: `alice/library-${index}` },
									]),
								),
							},
							[],
							{
								compile: () => Effect.die("Oversized dependencies reached the client compiler"),
								resolve: (reference) =>
									Effect.sync(() => {
										requested.push(reference.packageId);
										return paddedSource(sizes[requested.length - 1] ?? 0);
									}),
							},
						),
					),
				),
			);
			assert(failure instanceof PluginBuildFailure);
			expect(failure.diagnostics).toEqual([
				{
					phase: "validate",
					severity: "error",
					code: "dependency-too-large",
					message: `Dependencies have more than ${PLUGIN_DEPENDENCY_LIMITS.totalSourceBytes} bytes of TypeScript sources and messages in total`,
				},
			]);
			expect(requested).toEqual([
				"alice/library-0",
				"alice/library-1",
				"alice/library-2",
				"alice/library-3",
			]);
		}),
	);

	it.effect("resolves no dependencies for a client without any", () =>
		Effect.gen(function* () {
			const compiled: Array<unknown> = [];
			yield* buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
				Effect.provide(
					ports({ ...extensionManifest, dependencies: {} }, [], {
						compile: (input) =>
							Effect.sync(() => {
								compiled.push(input.dependencySources);
								return compiledClient;
							}),
					}),
				),
			);
			expect(compiled).toEqual([{}]);
		}),
	);

	it.effect("rejects hook misuse, unhandled promises and variables used only in types", () =>
		Effect.gen(function* () {
			const failure = yield* Effect.flip(
				buildPluginSource({
					ryotRelease: "11.0.0",
					tree: tree({
						"shared/tasks.ts": [
							"export const save = async () => 1;",
							"export const saveTwice = () => {",
							"\tsave();",
							"\tvoid save();",
							"};",
							"const count = 1;",
							"export type Count = typeof count;",
						].join("\n"),
						"client/home.tsx": [
							'import { useAppForm } from "@ryot-io/plugin-ui-sdk/form";',
							'import { useState } from "react";',
							"export const Home = ({ open }: { readonly open: boolean }) => {",
							"\tif (open) {",
							"\t\tuseState(0);",
							"\t}",
							"\tconst form = useAppForm({ defaultValues: {} });",
							'\treturn <button type="button" onClick={() => { form.handleSubmit(); }} />;',
							"};",
						].join("\n"),
					}),
				}).pipe(Effect.provide(ports())),
			);
			assert(failure instanceof PluginBuildFailure);
			expect(
				failure.diagnostics.map(({ code, file, line, phase, column }) => [
					phase,
					code,
					file,
					line,
					column,
				]),
			).toEqual([
				["lint", "react-hooks/rules-of-hooks", "client/home.tsx", 5, 3],
				["lint", "@typescript-eslint/no-floating-promises", "client/home.tsx", 8, 48],
				["lint", "@typescript-eslint/no-floating-promises", "shared/tasks.ts", 3, 2],
				["lint", "@typescript-eslint/no-floating-promises", "shared/tasks.ts", 4, 2],
				["lint", "@typescript-eslint/no-unused-vars", "shared/tasks.ts", 6, 7],
			]);
		}),
	);

	it.effect("lints a client against the types of its dependencies' exports", () =>
		Effect.gen(function* () {
			const failure = yield* Effect.flip(
				buildPluginSource({
					ryotRelease: "11.0.0",
					tree: tree({
						"client/entries/home.tsx": [
							'import load from "@ryot-io/plugins/media/card";',
							"export default function Home() {",
							"\tload();",
							"\treturn null;",
							"}",
						].join("\n"),
					}),
				}).pipe(
					Effect.provide(
						ports(
							{
								...extensionManifest,
								dependencies: { media: extensionManifest.dependencies.media },
							},
							[],
							{
								compile: () => Effect.succeed(compiledClient),
								resolve: () =>
									Effect.succeed({
										...dependencySource(mediaCatalog),
										files: {
											"shared/messages/en.json": encoder.encode(mediaCatalog),
											"client/entries/card.tsx": encoder.encode("export default async () => 1;"),
										},
									}),
							},
						),
					),
				),
			);
			assert(failure instanceof PluginBuildFailure);
			expect(failure.diagnostics).toMatchObject([
				{
					line: 3,
					column: 2,
					phase: "lint",
					file: "client/entries/home.tsx",
					code: "@typescript-eslint/no-floating-promises",
				},
			]);
		}),
	);

	it.effect("rejects every comment that suppresses a lint rule or a type error", () =>
		Effect.gen(function* () {
			const failure = yield* Effect.flip(
				buildPluginSource({
					ryotRelease: "11.0.0",
					tree: tree({
						"shared/suppressed.ts": [
							"// eslint-disable-next-line no-console",
							"/* oxlint-disable */",
							"// @ts-ignore",
							"export const ignored: number = 1;",
							"\t/** @ts-expect-error */",
							"// @ts-nocheck",
						].join("\n"),
					}),
				}).pipe(Effect.provide(ports())),
			);
			assert(failure instanceof PluginBuildFailure);
			expect(
				failure.diagnostics.map(({ code, file, line, phase, column }) => [
					phase,
					code,
					file,
					line,
					column,
				]),
			).toEqual([
				["lint", "suppression-comment", "shared/suppressed.ts", 1, 1],
				["lint", "suppression-comment", "shared/suppressed.ts", 2, 1],
				["lint", "suppression-comment", "shared/suppressed.ts", 3, 1],
				["lint", "suppression-comment", "shared/suppressed.ts", 5, 2],
				["lint", "suppression-comment", "shared/suppressed.ts", 6, 1],
			]);
		}),
	);
	it.effect("rejects a suppression on any line of a block comment, outside strings", () =>
		Effect.gen(function* () {
			const failure = yield* Effect.flip(
				buildPluginSource({
					ryotRelease: "11.0.0",
					tree: tree({
						"shared/suppressed.ts": [
							'export const glob = "src/**/*.ts";',
							"/**",
							" * Explains the next line.",
							" * @ts-expect-error */",
							"export const size: number = glob.length; /// @ts-ignore",
							"/*",
							"  eslint-disable no-console",
							"*/",
						].join("\n"),
					}),
				}).pipe(Effect.provide(ports())),
			);
			assert(failure instanceof PluginBuildFailure);
			expect(failure.diagnostics.map(({ code, line, column }) => [code, line, column])).toEqual([
				["suppression-comment", 4, 2],
				["suppression-comment", 5, 42],
				["suppression-comment", 7, 3],
			]);
		}),
	);
});

linted({ ...PLUGIN_LINT_LIMITS, timeoutMs: 1 })(
	"buildPluginSource with a short lint limit",
	(it) => {
		it.effect("fails a lint that does not finish in time as a lint diagnostic", () =>
			Effect.gen(function* () {
				const failure = yield* Effect.flip(
					buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
						Effect.provide(ports()),
					),
				);
				assert(failure instanceof PluginBuildFailure);
				expect(failure.diagnostics.map(({ code, phase }) => [phase, code])).toEqual([
					["lint", "lint-timeout"],
				]);
			}),
		);
	},
);
