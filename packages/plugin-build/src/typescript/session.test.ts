import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, FileSystem, Layer, Path } from "effect";

import {
	createTypeScriptProject,
	resolveTypeScriptCompilerPath,
	type TypeScriptCompilerDiagnostic,
	typeScriptProjectErrors,
	type TypeScriptProjectOptions,
	TypeScriptSession,
} from "./session";

const virtualRoot = "/__ryot_test__";
const from = Bun.fileURLToPath(new URL(".", import.meta.url));
const compilerOptions = {
	types: [],
	strict: true,
	noEmit: true,
	lib: ["ES2022"],
	target: "ES2022",
	module: "ESNext",
};
const environmentFailure: TypeScriptCompilerDiagnostic = {
	line: 1,
	column: 1,
	file: "project",
	severity: "error",
	code: "ENVIRONMENT",
	message: "Dependencies failed type checking",
};

const project = (
	files: TypeScriptProjectOptions["files"],
	options: Partial<TypeScriptProjectOptions> = {},
) =>
	createTypeScriptProject({
		files,
		virtualRoot,
		projectKind: "test",
		entries: Object.keys(files),
		configuration: { compilerOptions },
		tsserverPath: resolveTypeScriptCompilerPath(from),
		...options,
	});

const errors = (
	files: TypeScriptProjectOptions["files"],
	options?: Partial<TypeScriptProjectOptions>,
) =>
	project(files, options).pipe(
		Effect.map(({ diagnostics }) => typeScriptProjectErrors(diagnostics, environmentFailure)),
	);

const leak = (specifier: string) =>
	`import { secret } from "${specifier}";\nexport const leak: "other" = secret;`;

const codes = (diagnostics: readonly TypeScriptCompilerDiagnostic[]) =>
	diagnostics.map(({ code, file }) => `${file}:${code}`);

layer(TypeScriptSession.layer)((test) => {
	test.effect(
		"collects project and source diagnostics and exposes entry source files",
		() =>
			Effect.gen(function* () {
				const result = yield* project({
					"semantic.ts": "const value: string = 1;",
					"syntactic.ts": "export const broken = ;",
				});

				expect(Object.keys(result.entrySourceFiles)).toEqual(["semantic.ts", "syntactic.ts"]);
				expect(result.sourceFiles).toHaveLength(2);
				expect(result.diagnostics.environment).toEqual([]);
				const diagnosticCodes = result.diagnostics.project.map(({ code }) => code);
				expect(diagnosticCodes.filter((code) => code === "TS2322")).toHaveLength(1);
				expect(diagnosticCodes.filter((code) => code === "TS1109")).toHaveLength(1);
			}),
		testTimeout,
	);

	test.effect(
		"rechecks changed, added, removed and re-rooted files across checks of one session",
		() =>
			Effect.gen(function* () {
				expect(codes(yield* errors({ "a.ts": "export const a: string = 1;" }))).toEqual([
					"a.ts:TS2322",
				]);
				expect(
					codes(
						yield* errors({
							"a.ts": 'export const a: string = "1";',
							"b.ts": 'import { a } from "./a";\nexport const b: number = a;',
						}),
					),
				).toEqual(["b.ts:TS2322"]);
				expect(yield* errors({ "a.ts": 'export const a: string = "1";' })).toEqual([]);
				expect(
					codes(
						yield* errors(
							{ "b.ts": 'import { a } from "./a";\nexport const b = a;' },
							{ virtualRoot: "/__ryot_other__" },
						),
					),
				).toEqual(["b.ts:TS2307"]);
			}),
		testTimeout,
	);
});

const dependencyProject = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-typescript-" });
	const dependency = path.join(directory, "dependency.ts");
	yield* fs.writeFileString(dependency, "\n\nexport const value: string = 1;\n");
	const diagnostics = yield* errors(
		{ "source.ts": 'import { value } from "dependency";\nexport const copy = value;' },
		{
			configuration: {
				compilerOptions: { ...compilerOptions, paths: { dependency: [dependency] } },
			},
		},
	);
	return { dependency, diagnostics };
});

layer(Layer.merge(BunServices.layer, TypeScriptSession.layer))((test) => {
	test.effect(
		"trusts resolved dependencies when checking projects",
		() =>
			Effect.gen(function* () {
				expect((yield* dependencyProject).diagnostics).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"reads no host file outside the allowed roots",
		() =>
			Effect.gen(function* () {
				const fs = yield* FileSystem.FileSystem;
				const path = yield* Path.Path;
				const directory = yield* fs.realPath(
					yield* fs.makeTempDirectoryScoped({ prefix: "ryot-typescript-" }),
				);
				const allowed = path.join(directory, "allowed");
				const hidden = path.join(directory, "hidden");
				yield* fs.makeDirectory(allowed);
				yield* fs.makeDirectory(path.join(hidden, "types/listed"), { recursive: true });
				yield* fs.writeFileString(
					path.join(allowed, "value.ts"),
					'export const value = "allowed" as const;\n',
				);
				yield* fs.writeFileString(
					path.join(hidden, "secret.ts"),
					'export const secret = "host-secret" as const;\n',
				);
				yield* fs.writeFileString(
					path.join(hidden, "global.d.ts"),
					'declare const referenced: "host-secret";\n',
				);
				yield* fs.writeFileString(
					path.join(hidden, "types/listed/index.d.ts"),
					'declare const listed: "host-secret";\n',
				);
				yield* fs.symlink(path.join(hidden, "secret.ts"), path.join(allowed, "link.ts"));
				yield* fs.symlink(hidden, path.join(allowed, "links"));

				const files = {
					"mapped.ts": leak("mapped"),
					"link.ts": leak(`${allowed}/link`),
					"absolute.ts": leak(`${hidden}/secret`),
					"links.ts": leak(`${allowed}/links/secret`),
					"virtual-parent.ts": leak(`..${hidden}/secret`),
					"listed.ts": 'export const leak: "other" = listed;',
					"host-parent.ts": leak(`${allowed}/../hidden/secret`),
					"allowed.ts": `import { value } from "${allowed}/value";\nexport const copy: "allowed" = value;`,
					"referenced.ts": `/// <reference path="${hidden}/global.d.ts" />\nexport const leak: "other" = referenced;`,
					"import-type.ts": `export const leak: "other" = secret;\ndeclare const secret: typeof import("${hidden}/secret").secret;`,
				};
				const configuration = {
					compilerOptions: {
						...compilerOptions,
						types: ["*"],
						typeRoots: [`${hidden}/types`],
						paths: { mapped: [`${hidden}/secret.ts`] },
					},
				};
				const sources = Object.keys(files).filter((file) => file !== "allowed.ts");

				const unrestricted = yield* errors(files, { configuration });
				expect(new Set(codes(unrestricted))).toEqual(
					new Set(sources.map((file) => `${file}:TS2322`)),
				);
				expect(unrestricted.every(({ message }) => message.includes("host-secret"))).toBe(true);

				const restricted = yield* errors(files, {
					configuration,
					hostRoots: [allowed],
					virtualRoot: "/__ryot_restricted__",
				});
				expect(new Set(codes(restricted))).toEqual(
					new Set([
						"link.ts:TS2307",
						"links.ts:TS2307",
						"listed.ts:TS2304",
						"mapped.ts:TS2307",
						"absolute.ts:TS2307",
						"referenced.ts:TS2304",
						"referenced.ts:TS6053",
						"host-parent.ts:TS2307",
						"import-type.ts:TS2307",
						"virtual-parent.ts:TS2307",
					]),
				);
				expect(restricted.some(({ message }) => message.includes("host-secret"))).toBe(false);
			}),
		testTimeout,
	);
});

layer(Layer.merge(BunServices.layer, TypeScriptSession.environmentLayer))((test) =>
	test.effect(
		"verifies dependencies as environment errors located in their own files",
		() =>
			Effect.gen(function* () {
				const { dependency, diagnostics } = yield* dependencyProject;

				expect(diagnostics).toEqual([
					environmentFailure,
					{
						line: 3,
						length: 5,
						column: 14,
						code: "TS2322",
						file: dependency,
						severity: "error",
						message: "Type 'number' is not assignable to type 'string'.",
					},
				]);
			}),
		testTimeout,
	),
);
