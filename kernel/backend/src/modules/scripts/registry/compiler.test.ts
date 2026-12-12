import { expect } from "bun:test";

import { arrayContaining, objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { SandboxCompiler } from "./compiler";
import {
	compilationFailureForTest as compileFailure,
	compileSandboxSourceForTest as compile,
	validSandboxSource as validSource,
} from "./compiler.test-support";

const approvedDependencyImports = [
	"@ryot-io/plugin-kit/effect",
	"@ryot-io/plugin-backend-sdk/cheerio",
	"@ryot-io/plugin-backend-sdk/fflate",
	"@ryot-io/plugin-backend-sdk/youtubei",
	"@ryot-io/plugin-backend-sdk/papaparse",
	"@ryot-io/plugin-backend-sdk/fast-xml-parser",
] as const;

const automationSource = `
import { Effect } from "@ryot-io/plugin-kit/effect";
import { defineAutomation } from "@ryot-io/plugin-backend-sdk/automation";

export default defineAutomation({
  name: "Automation",
  slug: "automation.test",
  run: () => Effect.succeed({}),
  trigger: {
    inputProjection: { signal: { properties: [] } },
    targets: [{ owner: { kind: "self" }, operation: "emit", resource: "signal", signalSchemaSlug: "test.signal" }],
  },
});
`;

const workflowSource = `
import { defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";

export default defineWorkflow({
  name: "Workflow",
  slug: "workflow.test",
  input: Schema.Struct({}),
  output: Schema.String,
  run: () => Effect.succeed({ output: "workflow" }),
});
`;

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"compiles one SDK script to an inline-source-mapped ESM module",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compile(
					validSource.replace(
						"export default defineOperation",
						'throw new Error("compilation must not execute source");\n\nexport default defineOperation',
					),
				);

				expect(compiled.format).toBe(1);
				expect(compiled.manifest).toEqual({
					capabilities: [],
					kind: "operation",
					name: "Plain value",
					slug: "plain-value",
					oauthConnectionFields: [],
					executableDependencies: [],
					requiredPluginConfigKeys: [],
					optionalPluginConfigKeys: [],
					runtimeImports: ["@ryot-io/plugin-kit/effect", "effect"],
				});
				expect(compiled.javascript).toContain("export {");
				expect(compiled.javascript).toContain("sourceMappingURL=data:application/json;base64,");
			}),
		testTimeout,
	);
});

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"compiles a typed automation definition",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compile(automationSource);

				expect(compiled.manifest.kind).toBe("automation");
				expect(compiled.manifest.slug).toBe("automation.test");
				expect(compiled.javascript).toContain("ryot:sandbox-script");
			}),
		testTimeout,
	);
});

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"compiles a workflow definition through the compiler worker-facing API",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compile(workflowSource);

				expect(compiled.manifest).toMatchObject({ kind: "workflow", slug: "workflow.test" });
				expect(compiled.javascript).toContain("sourceMappingURL=data:application/json;base64,");
			}),
		testTimeout,
	);
	test.effect.each(["Date.now()", "Math.random()"])(
		"rejects workflow nondeterminism through the worker-facing API: %s",
		(expression) =>
			Effect.gen(function* () {
				const failure = yield* compileFailure(
					workflowSource.replace(
						'Effect.succeed({ output: "workflow" })',
						`Effect.succeed({ output: String(${expression}) })`,
					),
				);
				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						file: "script.ts",
						code: "RYOT_WORKFLOW_DETERMINISM",
						message: stringContaining(expression.slice(0, -2)),
					}),
				]);
			}),
		testTimeout,
	);
});

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"externalizes every approved SDK runtime dependency",
		() =>
			Effect.gen(function* () {
				const source = `${approvedDependencyImports.map((specifier) => `import "${specifier}";`).join("\n")}\n${validSource}`;
				const compiled = yield* compile(source);
				const emittedModule = compiled.javascript.split("//# sourceMappingURL", 1)[0] ?? "";

				for (const specifier of approvedDependencyImports) {
					expect(emittedModule).toContain(`"${specifier}"`);
				}
				expect(emittedModule).not.toMatch(
					/\b(?:from|import)\s*["'](?:cheerio|fast-xml-parser|fflate|papaparse|youtubei\.js|zod)(?:[/'"])/,
				);
				expect(new TextEncoder().encode(emittedModule).byteLength).toBeLessThan(128 * 1024);
			}),
		testTimeout,
	);
});

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"returns an actionable TypeScript diagnostic",
		() =>
			Effect.gen(function* () {
				const failure = yield* compileFailure(
					validSource.replace("{ output: input.value }", '{ output: "wrong" }'),
				);

				expect(failure._tag).toBe("SandboxCompilationFailure");
				expect(failure.diagnostics.length).toBeGreaterThan(0);
				expect(failure.diagnostics[0]).toMatchObject({ file: "script.ts", severity: "error" });
				expect(failure.diagnostics.some((diagnostic) => diagnostic.code.startsWith("TS"))).toBe(
					true,
				);
			}),
		testTimeout,
	);
});

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"rejects source-authored manifest capabilities",
		() =>
			Effect.gen(function* () {
				const failure = yield* compileFailure(
					validSource.replace('slug: "plain-value",', 'slug: "plain-value",\n  capabilities: [],'),
				);

				expect(failure.diagnostics).toEqual<unknown>(
					arrayContaining([objectContaining({ code: "TS2353", severity: "error" })]),
				);
			}),
		testTimeout,
	);
});

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"rejects direct package, runtime, URL, Node, Bun, and relative imports",
		() =>
			Effect.gen(function* () {
				for (const specifier of [
					"zod",
					"npm:zod@4.4.3",
					"deno:npm:zod@4.4.3",
					"@ryot-io/plugin-backend-sdk/testing",
					"https://example.com/module.ts",
					"node:fs",
					"bun:test",
					"./helper.ts",
				]) {
					const failure = yield* compileFailure(`import "${specifier}";\n${validSource}`);

					expect(failure.diagnostics).toEqual<unknown>([
						objectContaining({
							line: 1,
							code: "RYOT_IMPORT",
							message: stringContaining(`Import "${specifier}" is not allowed`),
						}),
					]);
				}
			}),
		testTimeout,
	);
});

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"rejects computed dynamic imports before resolution",
		() =>
			Effect.gen(function* () {
				const failure = yield* compileFailure(
					`${validSource}\nconst dependency = "@ryot-io/plugin-backend-sdk/cheerio";\nvoid import(dependency);`,
				);

				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({ code: "RYOT_IMPORT", message: "Dynamic imports are not allowed" }),
				]);
			}),
		testTimeout,
	);
});

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"rejects generated module loading and workers before bundling",
		() =>
			Effect.gen(function* () {
				for (const generatedModule of [
					"void Function('return import(\"npm:zod\")');",
					"void eval('require(\"node:fs\")');",
					'void new Worker("data:text/javascript,export default 1", { type: "module" });',
				]) {
					const failure = yield* compileFailure(`${validSource}\n${generatedModule}`);

					expect(failure.diagnostics).toEqual<unknown>([
						objectContaining({
							code: "RYOT_IMPORT",
							message: "Generated module loading and workers are not allowed",
						}),
					]);
				}
			}),
		testTimeout,
	);
});

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"rejects CommonJS require before bundling",
		() =>
			Effect.gen(function* () {
				const failure = yield* compileFailure(
					`${validSource}\ndeclare const require: (path: string) => unknown;\nrequire("./package.json");`,
				);

				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						code: "RYOT_IMPORT",
						message: "CommonJS require calls are not allowed",
					}),
				]);
			}),
		testTimeout,
	);
});

layer(SandboxCompiler.layer)((test) => {
	test.effect(
		"rejects a computed static manifest",
		() =>
			Effect.gen(function* () {
				const failure = yield* compileFailure(
					validSource.replace('name: "Plain value"', 'name: ["Plain", "value"].join(" ")'),
				);

				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						code: "RYOT_MANIFEST",
						message: "Manifest values must be JSON-safe literals",
					}),
				]);
			}),
		testTimeout,
	);
});
