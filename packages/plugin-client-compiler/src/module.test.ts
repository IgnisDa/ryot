import { expect } from "bun:test";

import { BunFileSystem, BunPath } from "@effect/platform-bun";
import { PLUGIN_DEPENDENCY_LIMITS } from "@ryot-io/contract/modules/plugins/manifest";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import {
	clientArtifactMetadata,
	clientDeclarationHash,
	type PluginClientArtifact,
} from "@ryot-io/plugin-client-contract";
import { catalogMessagesModule } from "@ryot-io/plugin-kit/messages-module";
import { arrayContaining, objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { TypeScriptSession } from "@ryot-io/typescript-compiler";
import { ViteBuildService } from "@ryot-io/vite-compiler";
import { compilerPlatformLayer } from "@ryot-io/vite-compiler/platform";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Layer, Path, Result } from "effect";

import { CLIENT_PLUGIN_COMPILER_LIMITS } from "./limits";
import { compileClientPluginModule } from "./module";

const bytes = (contents: string) => new TextEncoder().encode(contents);
const packageId = PluginPackageId.make("test/primary");
const dependencyPackageId = PluginPackageId.make("test/dependency");
const pluginIdentity = {
	packageId,
	catalog: {},
	kind: "plugin" as const,
	clientDeclarationHash: clientDeclarationHash({ homeView: null }),
};
const text = (contents: undefined | Uint8Array) => new TextDecoder().decode(contents);
const assertDefined: <Value>(value: Value | undefined) => asserts value is Value = (value) => {
	expect(value).toBeDefined();
};
const requiredFile = (artifact: PluginClientArtifact, name: string) => {
	const file = artifact.files.find((candidate) => candidate.name === name);
	assertDefined(file);
	return file;
};

const emittedLayer = (javascript: string, css = "") =>
	Layer.mergeAll(
		BunPath.layer,
		BunFileSystem.layer,
		TypeScriptSession.layer,
		Layer.succeed(
			ViteBuildService,
			ViteBuildService.of({
				build: () =>
					Effect.succeed({
						output: [
							{ imports: [], type: "chunk", code: javascript, fileName: "module.js" },
							{ source: css, type: "asset", fileName: "module.css" },
						],
					}),
			}),
		),
	);

const emittedInput = {
	...pluginIdentity,
	publicExports: { home: { entry: "client/home.tsx", kind: "component" as const } },
	files: { "client/home.tsx": bytes("export default function Home() { return null; }") },
};

it.layer(emittedLayer("export const activity = () => null;"))(
	"analytics section contract",
	(test) => {
		test.effect(
			"accepts a generic section with the shared selection and exact reference",
			() =>
				Effect.gen(function* () {
					const compiled = yield* compileClientPluginModule({
						...emittedInput,
						publicExports: {
							activity: { kind: "analytics-section", entry: "client/activity.tsx" },
						},
						files: {
							"client/activity.tsx": bytes(`
import type { AnalyticsSectionProps } from "@ryot-io/plugin-client-sdk/plugin";
export default function Activity({ selection, timeZone, reference }: AnalyticsSectionProps) {
  return <p>{reference.pluginId}: {selection.range.kind} ({timeZone})</p>;
}`),
						},
					});
					expect(compiled.artifact.files.some(({ name }) => name === "module.js")).toBe(true);
				}),
			testTimeout,
		);
		test.effect(
			"rejects section exports requiring unsupported host props",
			() =>
				Effect.gen(function* () {
					const error = yield* compileClientPluginModule({
						...emittedInput,
						publicExports: {
							activity: { kind: "analytics-section", entry: "client/activity.tsx" },
						},
						files: {
							"client/activity.tsx": bytes(
								"export default function Activity({ secret }: { secret: string }) { return <p>{secret}</p>; }",
							),
						},
					}).pipe(Effect.flip);
					expect(error.diagnostics.some(({ message }) => message.includes("secret"))).toBe(true);
				}),
			testTimeout,
		);
	},
);

const inputAtSize = (size: number) => ({
	...emittedInput,
	files: {
		...emittedInput.files,
		"client/padding.ts": bytes(
			`/*${" ".repeat(size - emittedInput.files["client/home.tsx"].byteLength - 4)}*/`,
		),
	},
});

it.layer(emittedLayer("export default {};"))("source input capacity", (test) => {
	test.effect(
		"accepts source input at the combined size boundary",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileClientPluginModule(
					inputAtSize(CLIENT_PLUGIN_COMPILER_LIMITS.sourceBytes),
				);
				expect(compiled.artifact.files.some(({ name }) => name === "module.js")).toBe(true);
			}),
		testTimeout,
	);
	test.effect(
		"rejects source input one byte over the combined size boundary",
		() =>
			Effect.gen(function* () {
				const error = yield* compileClientPluginModule(
					inputAtSize(CLIENT_PLUGIN_COMPILER_LIMITS.sourceBytes + 1),
				).pipe(Effect.flip);
				expect(error.diagnostics.some(({ code }) => code === "RYOT_CLIENT_SOURCE_SIZE")).toBe(true);
			}),
		testTimeout,
	);
});

const catalogKeys = Array.from({ length: 2000 }, (_, index) => `home.item-${index}`);
const messagesInput = (call: string) => {
	const home = bytes(
		`import { catalogMessage } from "../shared/messages.generated";\nexport const title = ${call};\nexport default function Home() { return null; }`,
	);
	return {
		...emittedInput,
		catalog: Object.fromEntries(
			catalogKeys.map((key) => [key, [{ value: "name", type: 1 as const }]]),
		),
		files: {
			"client/home.tsx": home,
			"client/padding.ts": bytes(
				`/*${" ".repeat(CLIENT_PLUGIN_COMPILER_LIMITS.sourceBytes - home.byteLength - 4)}*/`,
			),
		},
	};
};

it.layer(emittedLayer("export default {};"))("generated message builder", (test) => {
	test.effect(
		"types messages from the catalog without counting the builder as source",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileClientPluginModule(
					messagesInput('catalogMessage("home.item-1999", { name: "Ada" })'),
				);
				expect(compiled.artifact.files.some(({ name }) => name === "module.js")).toBe(true);

				const error = yield* compileClientPluginModule(
					messagesInput('catalogMessage("home.item-1999", { name: 1 })'),
				).pipe(Effect.flip);
				expect(error.diagnostics).toEqual<unknown>(
					arrayContaining([objectContaining({ file: "client/home.tsx" })]),
				);
			}),
		testTimeout,
	);
	test.effect(
		"rejects authored builder sources and catalogs over the catalog limits",
		() =>
			Effect.gen(function* () {
				const authored = yield* compileClientPluginModule({
					...emittedInput,
					files: {
						...emittedInput.files,
						"shared/messages.generated.ts": bytes("export const catalogMessage = 1;"),
					},
				}).pipe(Effect.flip);
				expect(authored.diagnostics).toEqual<unknown>([
					objectContaining({
						code: "RYOT_CLIENT_SOURCE_PATH",
						file: "shared/messages.generated.ts",
					}),
				]);

				const oversized = yield* compileClientPluginModule({
					...emittedInput,
					catalog: Object.fromEntries(
						Array.from({ length: 5001 }, (_, index) => [`home.item-${index}`, []]),
					),
				}).pipe(Effect.flip);
				expect(oversized.diagnostics).toEqual<unknown>([
					objectContaining({
						code: "RYOT_CLIENT_MESSAGES",
						message: "error too-many-keys: Catalog has more than 5000 keys",
					}),
				]);
			}),
		testTimeout,
	);
});

for (const [reference, accepted] of [
	["./module.js?query#fragment", true],
	["module.js#fragment", true],
	["/module.js", false],
	["./nested/../module.js", false],
	["../module.js", false],
	["./nested/module.js", false],
	["#fragment", true],
	["data:text/javascript,export default 1", true],
	["https://example.com/module.js", true],
	["custom:module", true],
	["//example.com/module.js", true],
	["react", true],
	["undeclared-package", false],
] satisfies readonly (readonly [string, boolean])[]) {
	it.layer(emittedLayer(`export * from ${JSON.stringify(reference)};`))(
		`plugin output policy: ${reference}`,
		(test) => {
			test.effect(
				accepted ? "accepts the reference" : "rejects the reference",
				() =>
					Effect.gen(function* () {
						const result = yield* compileClientPluginModule(emittedInput).pipe(Effect.result);
						expect(result._tag).toBe(accepted ? "Success" : "Failure");
					}),
				testTimeout,
			);
		},
	);
}

it.layer(
	emittedLayer(
		'const text = `;import "missing.js"`; /* ;export * from "other.js" */ export { text };',
	),
)("emitted reference syntax", (test) => {
	test.effect(
		"ignores import-like text inside strings and comments",
		() =>
			Effect.gen(function* () {
				const { artifact } = yield* compileClientPluginModule(emittedInput);
				expect(text(requiredFile(artifact, "module.js").contents)).toContain("missing.js");
			}),
		testTimeout,
	);
});

it.layer(emittedLayer('export * from "./missing.js";'))("emitted missing reference", (test) => {
	test.effect(
		"rejects a real missing re-export",
		() =>
			Effect.gen(function* () {
				const error = yield* compileClientPluginModule(emittedInput).pipe(Effect.flip);
				expect(error.diagnostics[0]?.message).toContain("missing.js");
			}),
		testTimeout,
	);
});

it.layer(
	emittedLayer(
		'import { deflateSync, inflateSync } from "@ryot-io/plugin-kit/compression"; export { deflateSync, inflateSync };',
	),
)("shared compression shim", (test) => {
	test.effect(
		"allows compression shim imports from shared sources",
		() =>
			Effect.gen(function* () {
				const { artifact } = yield* compileClientPluginModule({
					...pluginIdentity,
					publicExports: { home: { kind: "component", entry: "client/home.tsx" } },
					files: {
						"shared/compression.ts": bytes(`
import { deflateSync, inflateSync } from "@ryot-io/plugin-kit/compression";

export const compress = [deflateSync, inflateSync];
`),
						"client/home.tsx": bytes(
							'import { compress } from "../shared/compression"; export default function Home() { return <span>{compress.length}</span>; }',
						),
					},
				});
				expect(text(requiredFile(artifact, "module.js").contents)).toContain(
					"@ryot-io/plugin-kit/compression",
				);
			}),
		testTimeout,
	);
});

it.layer(emittedLayer('import value from "./missing.js"; export default value;'))(
	"emitted static import",
	(test) => {
		test.effect(
			"rejects a missing static import",
			() =>
				Effect.gen(function* () {
					const error = yield* compileClientPluginModule(emittedInput).pipe(Effect.flip);
					expect(error.diagnostics[0]?.message).toContain("missing.js");
				}),
			testTimeout,
		);
	},
);

it.layer(emittedLayer('const page = import("./missing.js"); export default page;'))(
	"emitted dynamic import",
	(test) => {
		test.effect(
			"rejects a missing literal dynamic import",
			() =>
				Effect.gen(function* () {
					const error = yield* compileClientPluginModule(emittedInput).pipe(Effect.flip);
					expect(error.diagnostics[0]?.message).toContain("missing.js");
				}),
			testTimeout,
		);
	},
);

it.layer(emittedLayer("const page = import(path); export default page;"))(
	"emitted expression import",
	(test) => {
		test.effect(
			"rejects a non-literal dynamic import",
			() =>
				Effect.gen(function* () {
					const error = yield* compileClientPluginModule(emittedInput).pipe(Effect.flip);
					expect(error.diagnostics[0]?.message).toContain("non-literal dynamic import");
				}),
			testTimeout,
		);
	},
);

it.layer(emittedLayer('export default new URL("./missing.png", import.meta.url);'))(
	"emitted asset URL",
	(test) => {
		test.effect(
			"rejects a missing import.meta asset reference",
			() =>
				Effect.gen(function* () {
					const error = yield* compileClientPluginModule(emittedInput).pipe(Effect.flip);
					expect(error.diagnostics[0]?.message).toContain("missing.png");
				}),
			testTimeout,
		);
	},
);

it.layer(emittedLayer("export default 1;", '@import "./missing.css";'))(
	"emitted CSS import",
	(test) => {
		test.effect(
			"rejects a missing stylesheet import",
			() =>
				Effect.gen(function* () {
					const error = yield* compileClientPluginModule(emittedInput).pipe(Effect.flip);
					expect(error.diagnostics[0]?.message).toContain("missing.css");
				}),
			testTimeout,
		);
	},
);

it.layer(compilerPlatformLayer)("compiled audio assets", (test) => {
	test.effect(
		"emits exact binary audio/mpeg bytes for static asset URLs",
		() =>
			Effect.gen(function* () {
				const sounds = [
					{ name: "add-entry", contents: new Uint8Array([0xff, 0x00, 0x49, 0x44, 0x33]) },
					{ name: "check", contents: new Uint8Array([0x00, 0x01, 0xfe, 0x7f]) },
					{ name: "timer-started", contents: new Uint8Array([0x49, 0x44, 0x33, 0x00, 0xff]) },
					{ name: "timer-completed", contents: new Uint8Array([0x80, 0x00, 0xfe, 0x49]) },
				];
				const references = sounds
					.map(({ name }) => `new URL(\`./sounds/${name}.mp3\`, import.meta.url).href`)
					.join(", ");
				const { artifact } = yield* compileClientPluginModule({
					...pluginIdentity,
					publicExports: { home: { kind: "component", entry: "client/home.tsx" } },
					files: {
						...Object.fromEntries(
							sounds.map(({ name, contents }) => [`client/sounds/${name}.mp3`, contents]),
						),
						"client/home.tsx": bytes(
							`const sources = [${references}]; export default function Home() { return <div>{sources.map((src) => <audio key={src} src={src} />)}</div>; }`,
						),
					},
				});
				const audioFiles = artifact.files.filter(({ contentType }) => contentType === "audio/mpeg");

				expect(audioFiles).toHaveLength(sounds.length);
				expect(audioFiles.map(({ contents }) => contents)).toEqual<unknown>(
					arrayContaining(sounds.map(({ contents }) => contents)),
				);
				expect(audioFiles.every(({ name }) => name.endsWith(".mp3"))).toBe(true);
			}),
		testTimeout,
	);
});

it.layer(compilerPlatformLayer)("nested source region names", (test) => {
	test.effect(
		"compiles client and shared imports using their canonical top-level region",
		() =>
			Effect.gen(function* () {
				const { artifact } = yield* compileClientPluginModule({
					...emittedInput,
					files: {
						"client/base.css": bytes(".nested-region { color: red; }"),
						"client/shared/styles.css": bytes('@import "../base.css";'),
						"shared/value.ts": bytes('export const value = "nested-region";'),
						"client/home.tsx": bytes('export { default } from "./shared/card";'),
						"shared/client/helper.ts": bytes('export { value } from "../value";'),
						"shared/shared/helper.ts": bytes('export { value } from "../value";'),
						"client/client/helper.ts": bytes(
							'export { value as other } from "../../shared/shared/helper";',
						),
						"client/shared/card.tsx": bytes(`
import { createElement } from "react";
import { value } from "../../shared/client/helper";
import { other } from "../client/helper";
import "./styles.css";
export default function Home() { return createElement("span", null, value + other); }
`),
					},
				});
				expect(text(requiredFile(artifact, "module.js").contents)).toContain("nested-region");
				expect(text(requiredFile(artifact, "module.css").contents)).toContain(".nested-region");
			}),
		testTimeout,
	);
});

it.layer(emittedLayer("export default {};"))("authored AST import policy", (test) => {
	test.effect.each([
		{
			path: "shared/value.ts",
			source: 'import {\n createElement\n} from "react"; export { createElement };',
		},
		{ path: "shared/value.ts", source: 'export {\n useState\n} from "react";' },
		{
			path: "shared/value.ts",
			source: 'import type {\n ReactNode\n} from "react"; export type Value = ReactNode;',
		},
		{ path: "shared/value.ts", source: 'export type Value = import("react").ReactNode;' },
		{
			path: "shared/value.ts",
			source:
				'import {\n PluginId\n} from "@ryot-io/plugin-client-sdk/plugin"; export { PluginId };',
		},
		{
			path: "client/value.ts",
			source: 'import type {\n Effect\n} from "effect"; export type Value = Effect.Effect<void>;',
		},
		{ path: "client/value.ts", source: 'export type Value = import("effect").Effect<void>;' },
		{ path: "client/value.ts", source: 'export const value = import /* gap */ ("react");' },
		{ path: "client/value.ts", source: "export const value = import(`react`);" },
		{ path: "client/value.ts", source: 'export const value = import.meta.glob("./*.ts");' },
		{ path: "client/value.ts", source: 'export const value = import.meta["globEager"]("./*.ts");' },
		{
			path: "client/value.ts",
			source: 'export const value = new URL("../../outside.svg", import.meta.url);',
		},
		{
			path: "client/value.ts",
			source: "export const value = new URL(`./missing.svg`, import.meta.url);",
		},
		{
			path: "client/value.ts",
			source:
				'const name = "dynamic"; export const value = new URL(`./${name}.svg`, import.meta.url);',
		},
	])(
		"rejects $source in $path before Vite",
		({ path, source }) =>
			Effect.gen(function* () {
				const failure = yield* compileClientPluginModule({
					...emittedInput,
					files: { ...emittedInput.files, [path]: bytes(source) },
				}).pipe(
					Effect.provideService(
						ViteBuildService,
						ViteBuildService.of({
							build: () => Effect.die("Invalid authored policy reached Vite"),
						}),
					),
					Effect.flip,
				);
				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({ file: path, code: "RYOT_CLIENT_IMPORT" }),
				]);
			}),
		testTimeout,
	);
});

const untrustedClientImport = (specifier: string) =>
	`Import "${specifier}" is not allowed; client plugins may only import React, Ryot client SDK and plugin kit entry points`;
const clientImportDiagnostic = (message: string) => ({
	message,
	line: 1,
	column: 1,
	severity: "error",
	file: "client/value.ts",
	code: "RYOT_CLIENT_IMPORT",
});
const compileClientValue = (source: string) =>
	compileClientPluginModule({
		...emittedInput,
		files: { ...emittedInput.files, "client/value.ts": bytes(source) },
	});

it.layer(emittedLayer("export default {};"))("authored client import forms", (test) => {
	test.effect.each([
		{ messages: [untrustedClientImport("effect")], source: 'import effect = require("effect");' },
		{
			messages: [untrustedClientImport("effect")],
			source: 'export namespace Loader { import effect = require("effect"); }',
		},
		{
			messages: [untrustedClientImport("effect")],
			source: 'declare module "virtual" { export * from "effect"; }',
		},
		{ source: 'export * from "effect";', messages: [untrustedClientImport("effect")] },
		{
			messages: [untrustedClientImport("effect")],
			source: 'export type Value = typeof import("effect");',
		},
		{
			source: 'export function load() { return import("react"); }',
			messages: ["Dynamic imports and Vite import-glob features are not allowed"],
		},
		{
			messages: ['Asset URL "./missing.svg" is not allowed'],
			source: 'export function asset() { return new URL("./missing.svg", import.meta.url); }',
		},
		{
			messages: [
				untrustedClientImport("effect"),
				untrustedClientImport("zod"),
				untrustedClientImport("lodash"),
				"Dynamic imports and Vite import-glob features are not allowed",
			],
			source: [
				'import effect = require("effect");',
				'export * from "zod";',
				'export type Loaded = typeof import("lodash");',
				'export const load = () => import("react");',
			].join("\n"),
		},
	])(
		"rejects $source before Vite",
		({ source, messages }) =>
			Effect.gen(function* () {
				const failure = yield* compileClientValue(source).pipe(
					Effect.provideService(
						ViteBuildService,
						ViteBuildService.of({
							build: () => Effect.die("Invalid authored policy reached Vite"),
						}),
					),
					Effect.flip,
				);
				expect(failure.diagnostics).toEqual<unknown>(messages.map(clientImportDiagnostic));
			}),
		testTimeout,
	);

	test.effect.each([
		{
			declared: true,
			path: "shared/value.ts",
			source: 'import card from "@ryot-io/plugins/sample/card"; export { card };',
			message:
				'Import "@ryot-io/plugins/sample/card" is not allowed; plugin shared sources may only import Ryot plugin kit entry points',
		},
		...["@ryot-io/plugins/sample", "@ryot-io/plugins/sample/a/b", "@ryot-io/plugins/Sample/x"].map(
			(specifier) => ({
				declared: true,
				path: "client/value.ts",
				source: `import card from "${specifier}"; export { card };`,
				message: `Public plugin import "${specifier}" is not present in the authorized export map`,
			}),
		),
		{
			declared: false,
			path: "client/value.ts",
			source: 'import card from "@ryot-io/plugins/constructor/x"; export { card };',
			message:
				'Public plugin import "@ryot-io/plugins/constructor/x" is not present in the authorized export map',
		},
		{
			declared: false,
			path: "client/value.ts",
			source: 'export type Value = import("@ryot-io/plugins/undeclared/x").T;',
			message:
				'Public plugin import "@ryot-io/plugins/undeclared/x" is not present in the authorized export map',
		},
	])(
		"rejects plugin import $source in $path before Vite",
		({ path, source, message, declared }) =>
			Effect.gen(function* () {
				const failure = yield* compileClientPluginModule({
					...emittedInput,
					files: { ...emittedInput.files, [path]: bytes(source) },
					...(declared
						? {
								pluginDependencies: {
									sample: { scope: "user" as const, packageId: dependencyPackageId },
								},
							}
						: {}),
				}).pipe(
					Effect.provideService(
						ViteBuildService,
						ViteBuildService.of({
							build: () => Effect.die("Invalid authored policy reached Vite"),
						}),
					),
					Effect.flip,
				);
				expect(failure.diagnostics).toEqual([
					{
						message,
						line: 1,
						column: 1,
						file: path,
						severity: "error",
						code: "RYOT_CLIENT_IMPORT",
					},
				]);
			}),
		testTimeout,
	);

	test.effect(
		"accepts an approved import type expression in client sources",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileClientValue(
					'export type Value = import("react").ReactNode;',
				);
				expect(compiled.artifact.files.map(({ name }) => name)).toContain("module.js");
			}),
		testTimeout,
	);

	test.effect(
		"leaves type reference directives to the TypeScript project",
		() =>
			Effect.gen(function* () {
				const result = yield* compileClientValue(
					'/// <reference types="react" />\nexport const value = 1;',
				).pipe(Effect.result);
				const diagnostics = Result.isFailure(result) ? result.failure.diagnostics : [];
				expect(diagnostics.filter(({ code }) => code === "RYOT_CLIENT_IMPORT")).toEqual([]);
			}),
		testTimeout,
	);
});

const dependencySource = (files: Readonly<Record<string, string>>) => ({
	catalog: { "card.title": [{ value: "Card", type: 0 as const }] },
	files: Object.fromEntries(Object.entries(files).map(([path, source]) => [path, bytes(source)])),
	exports: {
		"item-card": { kind: "component" as const, entry: "client/entries/card.tsx" },
		"item-list": { kind: "component" as const, entry: "client/entries/list.tsx" },
	},
});
const typedDependency = dependencySource({
	"shared/broken.ts": "export const broken: string = 1;",
	"client/entries/list.tsx": "export default function List() { return null; }",
	"client/entries/card.tsx": `
import type { Catalog } from "../../shared/messages.generated";
import { broken } from "../../shared/broken";
import Nested from "@ryot-io/plugins/nested/card";
export default function Card(props: { count: number; title: keyof Catalog }) {
	return <p>{props.count}{broken}{Nested}</p>;
}`,
});
const compileWithDependency = (home: string, dependency = typedDependency) =>
	compileClientPluginModule({
		...emittedInput,
		files: { "client/home.tsx": bytes(home) },
		dependencySources: { sample: dependency },
		pluginDependencies: { sample: { scope: "user", packageId: dependencyPackageId } },
	}).pipe(
		Effect.provideService(
			ViteBuildService,
			ViteBuildService.of({ build: () => Effect.die("Invalid dependency import reached Vite") }),
		),
		Effect.flip,
	);
const compileWithHostImport = (module: string) =>
	compileWithDependency(
		'import { secret } from "@ryot-io/plugins/sample/item-card";\nexport const value: string = secret;\nexport default function Home() { return null; }',
		dependencySource({
			"client/entries/card.tsx": `export * from ${JSON.stringify(module)};\nexport default function Card() { return null; }`,
		}),
	);
const catalogModuleBytes = bytes(
	Result.getOrThrow(catalogMessagesModule(typedDependency.catalog)),
).byteLength;
/** Dependencies that each stage `sizes[index]` bytes, as `packageOf(index)`. */
const dependencyInputAtSize = (
	sizes: readonly number[],
	packageOf = (index: number) => `test/dependency-${index}`,
) => ({
	...emittedInput,
	pluginDependencies: Object.fromEntries(
		sizes.map((_, index) => [
			`dependency-${index}`,
			{ scope: "user" as const, packageId: PluginPackageId.make(packageOf(index)) },
		]),
	),
	dependencySources: Object.fromEntries(
		sizes.map((size, index) => [
			`dependency-${index}`,
			{
				...typedDependency,
				files: {
					"client/padding.css": new Uint8Array(size),
					"client/padding.ts": new Uint8Array(size - catalogModuleBytes),
				},
			},
		]),
	),
});

it.layer(emittedLayer("export default {};"))("typed plugin dependencies", (test) => {
	test.effect(
		"types imports against the dependency source and ignores its internal errors",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileClientPluginModule({
					...emittedInput,
					dependencySources: { sample: typedDependency },
					pluginDependencies: { sample: { scope: "user", packageId: dependencyPackageId } },
					files: {
						"client/home.tsx": bytes(
							'import Card from "@ryot-io/plugins/sample/item-card";\nexport default function Home() { return <Card count={1} title="card.title" />; }',
						),
					},
				});
				expect(compiled.artifact.files.some(({ name }) => name === "module.js")).toBe(true);
			}),
		testTimeout,
	);

	test.effect.each([
		{ props: 'count="1" title="card.title"' },
		{ props: 'count={1} title="card.missing"' },
	])(
		"rejects dependency component props $props",
		({ props }) =>
			Effect.gen(function* () {
				const failure = yield* compileWithDependency(
					`import Card from "@ryot-io/plugins/sample/item-card";\nexport default function Home() { return <Card ${props} />; }`,
				);
				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({ line: 2, code: "TS2322", file: "client/home.tsx" }),
				]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects a misspelled dependency export at its import",
		() =>
			Effect.gen(function* () {
				const failure = yield* compileWithDependency(
					'export const value = 1;\nimport Card from "@ryot-io/plugins/sample/item-crad";\nexport default function Home() { return <Card />; }',
				);
				expect(failure.diagnostics).toEqual([
					{
						line: 2,
						column: 1,
						severity: "error",
						file: "client/home.tsx",
						code: "RYOT_CLIENT_PLUGIN_EXPORT",
						message: `Dependency "sample" (user ${dependencyPackageId}) has no client export "item-crad"; it exports: item-card, item-list`,
					},
				]);
			}),
		testTimeout,
	);

	test.effect(
		"hides host files that dependency sources import",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-client-dependency-" });
				yield* fs.writeFileString(path.join(directory, "secret.ts"), "export const secret = 1;\n");
				const missing = yield* compileWithHostImport(path.join(directory, "missing"));
				expect(missing.diagnostics).toEqual<unknown>([
					objectContaining({ line: 1, code: "TS2614", file: "client/home.tsx" }),
				]);
				for (const module of [
					path.join(directory, "secret"),
					`../../../../../../..${path.join(directory, "secret")}`,
				]) {
					expect((yield* compileWithHostImport(module)).diagnostics).toEqual(missing.diagnostics);
				}
			}),
		testTimeout,
	);

	test.effect(
		"rejects an alias the plugin does not declare",
		() =>
			Effect.gen(function* () {
				const failure = yield* compileWithDependency(
					'import Card from "@ryot-io/plugins/other/item-card";\nexport default function Home() { return <Card />; }',
				);
				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						file: "client/home.tsx",
						code: "RYOT_CLIENT_IMPORT",
						message:
							'Public plugin import "@ryot-io/plugins/other/item-card" is not present in the authorized export map',
					}),
				]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects an import of a declared alias without dependency sources",
		() =>
			Effect.gen(function* () {
				const failure = yield* compileClientPluginModule({
					...emittedInput,
					pluginDependencies: { sample: { scope: "user", packageId: dependencyPackageId } },
					files: {
						"client/home.tsx": bytes(
							'import Card from "@ryot-io/plugins/sample/item-card";\nexport default function Home() { return <Card />; }',
						),
					},
				}).pipe(Effect.flip);
				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						line: 1,
						file: "client/home.tsx",
						code: "RYOT_CLIENT_PLUGIN_EXPORT",
						message: `Dependency "sample" (user ${dependencyPackageId}) has no client export "item-card"; it has no client exports`,
					}),
				]);
			}),
		testTimeout,
	);

	test.effect.each([
		{
			sizes: [PLUGIN_DEPENDENCY_LIMITS.sourceBytes + 1],
			message: `Dependency "dependency-0" source exceeds ${PLUGIN_DEPENDENCY_LIMITS.sourceBytes} bytes`,
		},
		{
			message: `Dependency sources exceed ${PLUGIN_DEPENDENCY_LIMITS.totalSourceBytes} bytes`,
			sizes: [
				PLUGIN_DEPENDENCY_LIMITS.sourceBytes,
				PLUGIN_DEPENDENCY_LIMITS.sourceBytes / 2,
				PLUGIN_DEPENDENCY_LIMITS.sourceBytes / 2 + 1,
			],
		},
	])(
		"rejects dependency sources over the size limits: $message",
		({ sizes, message }) =>
			Effect.gen(function* () {
				const failure = yield* compileClientPluginModule(dependencyInputAtSize(sizes)).pipe(
					Effect.flip,
				);
				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({ message, code: "RYOT_CLIENT_DEPENDENCY_SIZE" }),
				]);
			}),
		testTimeout,
	);

	test.effect.each([
		{ count: 2, name: "two packages", packageOf: (index: number) => `test/dependency-${index}` },
		{ count: 3, packageOf: () => "test/dependency", name: "one package under three aliases" },
	])(
		"accepts staged dependency sources at the size boundary from $name",
		({ count, packageOf }) =>
			Effect.gen(function* () {
				const compiled = yield* compileClientPluginModule(
					dependencyInputAtSize(
						Array.from({ length: count }, () => PLUGIN_DEPENDENCY_LIMITS.sourceBytes),
						packageOf,
					),
				);
				expect(compiled.artifact.files.some(({ name }) => name === "module.js")).toBe(true);
			}),
		testTimeout,
	);
});

it.layer(compilerPlatformLayer)("authored AST syntax", (test) => {
	test.effect(
		"accepts multiline approved imports and inert import text with stable artifacts",
		() =>
			Effect.gen(function* () {
				const input = {
					...emittedInput,
					files: {
						"shared/value.ts": bytes(`
import {
 Option
} from "@ryot-io/plugin-kit/effect";
export const value = Option.getOrElse(Option.some("ast-policy"), () => "");
`),
						"client/home.tsx": bytes(`
import {
 createElement
} from "react";
import { PluginId } from "@ryot-io/plugin-kit/schema";
import { value } from "../shared/value";
// import("not-a-module") and import.meta.glob("./*.ts") are inert.
const text = 'import("also-inert") new URL("../../outside.svg", import.meta.url)';
export default function Home() {
 return createElement("span", null, value + text + PluginId.make("sdk-import"));
}
`),
					},
				};
				const first = yield* compileClientPluginModule(input);
				const second = yield* compileClientPluginModule(input);
				expect(first.artifact).toEqual(second.artifact);
				expect(text(requiredFile(first.artifact, "module.js").contents)).toContain("ast-policy");
			}),
		testTimeout,
	);
});

it.layer(
	emittedLayer(
		"export default 1;",
		'/* url("./ignored.png") */ .page { background: url("./missing.png"); }',
	),
)("emitted CSS asset", (test) => {
	test.effect(
		"rejects a missing declaration URL without reading comments",
		() =>
			Effect.gen(function* () {
				const error = yield* compileClientPluginModule(emittedInput).pipe(Effect.flip);
				expect(error.diagnostics[0]?.message).toContain("missing.png");
			}),
		testTimeout,
	);
});

it.layer(emittedLayer("\ufeff  export default 1;\n", '/* url("./missing.png") */'))(
	"emitted executable bytes",
	(test) => {
		test.effect(
			"keeps the BOM, whitespace, and CSS comment bytes",
			() =>
				Effect.gen(function* () {
					const { artifact } = yield* compileClientPluginModule(emittedInput);
					expect(requiredFile(artifact, "module.js").contents).toEqual(
						bytes("\ufeff  export default 1;\n"),
					);
					expect(requiredFile(artifact, "module.css").contents).toEqual(
						bytes('/* url("./missing.png") */'),
					);
				}),
			testTimeout,
		);
	},
);

it.layer(compilerPlatformLayer)("compileClientPluginModule", (test) => {
	test.effect(
		"builds a reusable module with ordered exports, a separate stylesheet, and external dependencies",
		() =>
			Effect.gen(function* () {
				const input = {
					...pluginIdentity,
					pluginDependencies: {
						sample: { scope: "system" as const, packageId: dependencyPackageId },
					},
					publicExports: {
						zulu: { entry: "client/zulu.tsx", kind: "component" as const },
						alpha: { entry: "client/alpha.tsx", kind: "component" as const },
					},
					dependencySources: {
						sample: dependencySource({
							"client/entries/card.tsx":
								"export default function Card(props: { count: number; label: string }) { return <p>{props.label}{props.count}</p>; }",
						}),
					},
					files: {
						"client/plugin.css": bytes(".module-plugin { color: rebeccapurple; }"),
						"client/zulu.tsx": bytes(
							'import { label } from "../shared/label"; export default function Zulu() { return <p>{label}</p>; }',
						),
						"shared/label.ts": bytes(
							'import { Option } from "@ryot-io/plugin-kit/effect"; export const label = Option.getOrElse(Option.some("neutral shared"), () => "");',
						),
						"client/alpha.tsx": bytes(`
import "./plugin.css";
import { useState } from "react";
import { MarkdownContent } from "@ryot-io/plugin-ui-sdk/markdown";
import Card from "@ryot-io/plugins/sample/item-card";
import "@ryot-io/plugin-client-sdk/plugin";
import { label } from "../shared/label";

export default function Alpha() {
	const [count] = useState(1);
	return <><Card count={count} label={label} /><MarkdownContent text="**Description**" onOpenLink={() => undefined} /></>;
}
`),
					},
				};
				const { artifact } = yield* compileClientPluginModule(input);
				const names = artifact.files.map(({ name }) => name);
				const javascript = text(requiredFile(artifact, "module.js").contents);
				const stylesheet = requiredFile(artifact, "module.css");
				const css = text(stylesheet.contents);
				const imports = [
					...javascript.matchAll(/\bimport\s*(?:[^;\n]*?\bfrom\s*)?["']([^"']+)["']/g),
				].map((match) => match[1]);
				const cssImports = javascript.match(/import\s*["']\.\/module\.css["']/g) ?? [];

				expect(names).toEqual([...names].sort());
				expect(names).toContain("module.js");
				expect(names).toContain("module.css");
				expect(stylesheet.contentType).toBe("text/css; charset=utf-8");
				expect(css).toContain(".module-plugin");
				expect([
					...new Set(
						[...css.matchAll(/@layer ([\w,]+)/g)].flatMap((match) => match[1]?.split(",") ?? []),
					),
				]).toEqual(["properties", "theme", "base", "components", "utilities"]);
				expect(css).not.toContain("@font-face");
				expect(css).not.toContain("--color-red-500:");
				expect(css).not.toContain("--bg:");
				expect(cssImports).toHaveLength(0);
				expect(imports).toEqual<unknown>(
					arrayContaining([
						"react",
						"react/jsx-runtime",
						"@ryot-io/plugin-client-sdk/plugin",
						"@ryot-io/plugin-ui-sdk/markdown",
						`@ryot-io/plugins/system/${dependencyPackageId}/item-card`,
					]),
				);
				expect(imports).toContain("@ryot-io/plugin-kit/effect");
				expect(imports).not.toContain("effect");
				expect(javascript).toMatch(/export\{[^}]+as alpha,[^}]+as zulu\}/);
				expect(javascript).toMatch(/import\{["']?item-card["']? ?as \w+\}from/);
				expect(javascript).not.toContain("function Alpha");
				expect(artifact).not.toHaveProperty("compilerVersion");
				expect(artifact.hash).toBe(
					clientArtifactMetadata(input.packageId, artifact.files, artifact).hash,
				);
			}),
		testTimeout,
	);

	test.effect(
		"reuses package semantic and import-policy validation before building the module",
		() =>
			Effect.gen(function* () {
				const failure = yield* compileClientPluginModule({
					...pluginIdentity,
					publicExports: { invalid: { kind: "component", entry: "client/invalid.tsx" } },
					files: {
						"client/invalid.tsx": bytes(
							'import "effect"; export default function Invalid() { return null; }',
						),
					},
				}).pipe(Effect.flip);

				expect(failure.diagnostics[0]?.code).toBe("RYOT_CLIENT_IMPORT");
				expect(failure.diagnostics[0]?.file).toBe("client/invalid.tsx");
			}),
		testTimeout,
	);

	test.effect(
		"checks all archived sources and advertised export types before the module build",
		() =>
			Effect.gen(function* () {
				const input = {
					...pluginIdentity,
					publicExports: { home: { kind: "page" as const, entry: "client/home.tsx" } },
					files: {
						"client/home.tsx": bytes(
							"export default function Home(_props: { required: string }) { return null; }",
						),
					},
				};
				const invalidExport = yield* compileClientPluginModule(input).pipe(Effect.flip);
				expect(invalidExport.diagnostics).toEqual<unknown>(
					arrayContaining([objectContaining({ code: "TS2322" })]),
				);

				const invalidSource = yield* compileClientPluginModule({
					...input,
					files: {
						"shared/unreachable.ts": bytes("const invalid: string = 1;"),
						"shared/ignored.test.ts": bytes("const ignored: string = 1;"),
						"client/home.tsx": bytes("export default function Home() { return null; }"),
					},
				}).pipe(Effect.flip);
				expect(invalidSource.diagnostics).toEqual<unknown>(
					arrayContaining([objectContaining({ code: "TS2322", file: "shared/unreachable.ts" })]),
				);
				expect(
					invalidSource.diagnostics.some(({ file }) => file === "shared/ignored.test.ts"),
				).toBe(false);
			}),
		testTimeout,
	);

	test.effect(
		"rejects invalid package source paths and oversized assets during planning",
		() =>
			Effect.gen(function* () {
				const input = {
					...pluginIdentity,
					publicExports: { home: { kind: "page" as const, entry: "client/home.tsx" } },
					files: { "client/home.tsx": bytes("export default function Home() { return null; }") },
				};
				const pathFailure = yield* compileClientPluginModule({
					...input,
					files: { ...input.files, "client/../secret.ts": bytes("export {};") },
				}).pipe(Effect.flip);
				expect(pathFailure.diagnostics[0]?.code).toBe("RYOT_CLIENT_SOURCE_PATH");
				const assetFailure = yield* compileClientPluginModule({
					...input,
					files: {
						...input.files,
						"client/image.png": new Uint8Array(CLIENT_PLUGIN_COMPILER_LIMITS.assetBytes + 1),
					},
				}).pipe(Effect.flip);
				expect(assetFailure.diagnostics[0]?.code).toBe("RYOT_CLIENT_ASSET_SIZE");
			}),
		testTimeout,
	);

	test.effect(
		"emits a minified module with stylesheet asset references resolved",
		() =>
			Effect.gen(function* () {
				const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01]);
				const { artifact } = yield* compileClientPluginModule({
					...pluginIdentity,
					publicExports: { home: { kind: "page", entry: "client/home.tsx" } },
					files: {
						"client/image.png": image,
						"client/styles.css": bytes('.plugin-image { background: url("./image.png"); }'),
						"client/home.tsx": bytes(
							'import "./styles.css"; export default function Home() { return <div className="plugin-image">Rendered plugin</div>; }',
						),
					},
				});
				const asset = artifact.files.find(({ name }) => name.endsWith(".png"));
				assertDefined(asset);
				expect(asset.contents).toEqual(image);
				expect(text(requiredFile(artifact, "module.css").contents)).toContain(`./${asset.name}`);
				const javascript = text(requiredFile(artifact, "module.js").contents);
				expect(javascript).toContain("Rendered plugin");
				expect(javascript).not.toContain("function Home");
			}),
		testTimeout,
	);

	test.effect(
		"emits deterministic module files",
		() =>
			Effect.gen(function* () {
				const input = {
					...pluginIdentity,
					publicExports: { home: { entry: "client/home.tsx", kind: "component" as const } },
					files: {
						"client/styles.css": bytes(".client-test { color: red; }"),
						"shared/util.ts": bytes('export const sharedLabel = "shared";'),
						"client/home.tsx": bytes('const Home = () => "home"; export default Home;'),
					},
				};
				const first = yield* compileClientPluginModule(input);
				const second = yield* compileClientPluginModule(input);
				expect(
					second.artifact.files.map(({ name, contents }) => [name, sha256Hex(contents)]),
				).toEqual(first.artifact.files.map(({ name, contents }) => [name, sha256Hex(contents)]));
				expect(second.artifact.hash).toBe(first.artifact.hash);
			}),
		testTimeout,
	);
	test.effect(
		"binds identical aliases independently and leaves import-like strings unchanged",
		() =>
			Effect.gen(function* () {
				const input = {
					...emittedInput,
					files: {
						"client/home.tsx": bytes(
							'import Card from "@ryot-io/plugins/whiskey/card"; export default function Home() { return <Card label="@ryot-io/plugins/whiskey/card" />; }',
						),
					},
				};
				const whiskey = {
					...dependencySource({
						"client/entries/card.tsx":
							"export default function Card(props: { label: string }) { return <p>{props.label}</p>; }",
					}),
					exports: { card: { kind: "component" as const, entry: "client/entries/card.tsx" } },
				};
				const first = yield* compileClientPluginModule({
					...input,
					dependencySources: { whiskey },
					pluginDependencies: {
						whiskey: { packageId, scope: "system" },
						unused: { scope: "user", packageId: dependencyPackageId },
					},
				});
				const second = yield* compileClientPluginModule({
					...input,
					dependencySources: { whiskey },
					pluginDependencies: { whiskey: { scope: "user", packageId: dependencyPackageId } },
				});
				const firstJavascript = text(requiredFile(first.artifact, "module.js").contents);
				const secondJavascript = text(requiredFile(second.artifact, "module.js").contents);
				expect(firstJavascript).toContain(`@ryot-io/plugins/system/${packageId}/card`);
				expect(first.artifact.imports).toEqual([
					{ exportName: "card", reference: { packageId, scope: "system" } },
				]);
				expect(second.artifact.imports).toEqual([
					{ exportName: "card", reference: { scope: "user", packageId: dependencyPackageId } },
				]);
				expect(secondJavascript).toContain(`@ryot-io/plugins/user/${dependencyPackageId}/card`);
				expect(firstJavascript).toContain("@ryot-io/plugins/whiskey/card");
				expect(secondJavascript).toContain("@ryot-io/plugins/whiskey/card");
				expect(first.artifact.hash).not.toBe(second.artifact.hash);
				const failure = yield* compileClientPluginModule(input).pipe(Effect.flip);
				expect(failure.diagnostics[0]?.code).toBe("RYOT_CLIENT_IMPORT");
			}),
		testTimeout,
	);
	test.effect(
		"builds kernel modules without an authored package identity",
		() =>
			Effect.gen(function* () {
				const { files, publicExports } = emittedInput;
				const kernel = yield* compileClientPluginModule({
					files,
					publicExports,
					kind: "kernel",
					name: "Reference kernel",
				});
				expect(kernel.artifact).not.toHaveProperty("packageId");
				const plugin = yield* compileClientPluginModule(emittedInput);
				expect(plugin.artifact.packageId).toBe(packageId);
				expect(plugin.artifact.hash).not.toBe(kernel.artifact.hash);
			}),
		testTimeout,
	);
});
