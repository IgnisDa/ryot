import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { PLUGIN_DEPENDENCY_LIMITS } from "@ryot-io/contract/modules/plugins/manifest/metadata";
import type { PluginScript } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { declarationFragment } from "@ryot-io/plugin-backend-sdk/declaration";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { CATALOG_MESSAGES_MODULE } from "@ryot-io/plugin-kit/messages-module";
import { assert } from "@ryot-io/testing/assert";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Schema } from "effect";

import { buildPluginSource } from "./build";
import { encodeClientCompilerWorkerRequest } from "./client/protocol";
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
		garden: { scope: "system", packageId: "ryot/garden" },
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

	it.effect("sends each package's prepared sources once for every alias", () =>
		Effect.gen(function* () {
			const requested: Array<unknown> = [];
			const garden = { scope: "system", packageId: "ryot/garden" } as const;
			const aliases = Object.fromEntries(
				Array.from({ length: PLUGIN_DEPENDENCY_LIMITS.count - 1 }, (_, index) => [
					`garden-${index}`,
					garden,
				]),
			);
			const declaredDependencies = { ...aliases, tracker: trackerReference };
			yield* buildPluginSource({ tree: tree({}), ryotRelease: "11.0.0" }).pipe(
				Effect.provide(
					ports({ ...extensionManifest, dependencies: declaredDependencies }, [], {
						resolve: (reference) =>
							Effect.sync(() => {
								requested.push(reference);
								return reference.packageId === garden.packageId
									? dependencySource(mediaCatalog)
									: trackerSource;
							}),
						compile: (input) =>
							Effect.gen(function* () {
								const { dependencySources, pluginDependencies } = input;
								expect(Object.keys(dependencySources ?? {})).toEqual([
									"system/ryot/garden",
									"user/alice/tracker",
								]);
								const stagedGarden = dependencySources?.["system/ryot/garden"];
								expect(stagedGarden?.files[CATALOG_MESSAGES_MODULE]).toContain("card.title");
								expect(stagedGarden?.files["client/entries/card.tsx"]).toBe(cardSource);
								expect(stagedGarden?.exports).toEqual({ card: "client/entries/card.tsx" });
								expect(pluginDependencies).toEqual<unknown>(declaredDependencies);
								const request = yield* encodeClientCompilerWorkerRequest({
									workspaceJobId: "test",
									workspaceParentPath: "/test",
									input: { ...input, kind: "plugin" },
								}).pipe(Effect.orDie);
								expect(request.match(/client\/entries\/card\.tsx/g)).toHaveLength(2);
								return compiledClient;
							}),
					}),
				),
			);
			expect(requested).toEqual([garden, trackerReference]);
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
											["ryot/garden", dependencySource("{")],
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
					message: 'Dependency "garden" (system ryot/garden) has an invalid message catalog',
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
							'import load from "@ryot-io/plugins/garden/card";',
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
								dependencies: { garden: extensionManifest.dependencies.garden },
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
