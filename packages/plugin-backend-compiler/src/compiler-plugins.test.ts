import { expect } from "bun:test";

import { SandboxScriptMetadata } from "@ryot-app/contract/modules/scripts/schemas";
import { objectContaining, stringContaining } from "@ryot-app/testing/matchers";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { sha256Hex } from "@ryot-app/ts-utils/crypto";
import { compilerPlatformLayer } from "@ryot-app/vite-compiler/platform";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { derivePluginSandboxScripts } from "./compiler-plugin-manifest";
import { compilePluginSandboxEntries, compilePluginSandboxSourceEntries } from "./compiler-plugins";
import { declaredScriptMetadata } from "./script-metadata";

const digest = sha256Hex;

const script = (slug: string, imports: string, run: string, extra = "") => `
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
${imports}

${extra}
export default defineOperation({
  name: "${slug}",
  slug: "${slug}",
  input: Schema.Struct({}),
  output: Schema.Unknown,
  run: () => (${run}).pipe(Effect.map((output) => ({ output }))),
});
`;

const providerOperationModule = (operation: string) => `
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";

const Response = Schema.Struct({ ${operation}OnlyField: Schema.String });

export const ${operation} = () => Effect.die(Response);
`;

const providerSource = (fields: string, operations = `details: () => Effect.die("unused")`) => `
import { Effect } from "@ryot-app/plugin-kit/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

export default defineProvider({
slug: "record.catalog",
entitySchema: "record",
name: { key: "test.provider" },
information: { source: "Test source" },
${fields}
operations: { ${operations} },
});
`;

it.layer(compilerPlatformLayer)("plugin sandbox compilation", (test) => {
	test.effect(
		"runtime_import_facts_match_emitted_module_audit",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compilePluginSandboxSourceEntries(
					{
						"alias.sandbox.ts": script(
							"alias",
							'import { Schema as PluginSchema } from "effect";',
							"Effect.succeed(PluginSchema === Schema)",
						),
						"forms.sandbox.ts": script(
							"forms",
							'import type { load } from "@ryot-app/plugin-backend-sdk/cheerio";',
							"Effect.succeed(null)",
							'export { gzipSync } from "@ryot-app/plugin-backend-sdk/fflate";\nexport type Loader = typeof load;',
						),
					},
					[
						{ kind: "operation", entry: "alias.sandbox.ts" },
						{ kind: "operation", entry: "forms.sandbox.ts" },
					],
				);
				expect(
					Object.fromEntries(
						compiled.map(({ entry, compiled: module }) => [entry, module.manifest.runtimeImports]),
					),
				).toEqual({
					"alias.sandbox.ts": ["@ryot-app/plugin-kit/effect", "effect"],
					"forms.sandbox.ts": [
						"@ryot-app/plugin-backend-sdk/fflate",
						"@ryot-app/plugin-kit/effect",
						"effect",
					],
				});
				const dynamic = yield* Effect.flip(
					compilePluginSandboxSourceEntries(
						{
							"dynamic.sandbox.ts": script(
								"dynamic",
								"",
								'Effect.promise(() => import(["@ryot-app/plugin-backend-sdk", "papaparse"].join("/")))',
							),
						},
						[{ kind: "operation", entry: "dynamic.sandbox.ts" }],
					),
				);
				expect(dynamic).toEqual<unknown>(
					objectContaining({
						diagnostics: [objectContaining({ message: "Dynamic imports are not allowed" })],
					}),
				);
			}),
		testTimeout,
	);

	test.effect(
		"compiles plugin scripts in deterministic order with package-local shared modules",
		() =>
			Effect.gen(function* () {
				const packageRoot = new URL("../test-fixtures/multi-file-plugin", import.meta.url).pathname;
				const scripts = [
					{ kind: "operation", entry: "scripts/zeta.sandbox.ts" },
					{ kind: "operation", entry: "scripts/alpha.sandbox.ts" },
				] as const;
				const first = yield* compilePluginSandboxEntries(packageRoot, scripts);
				const second = yield* compilePluginSandboxEntries(packageRoot, scripts.toReversed());

				expect(first.map(({ entry }) => entry)).toEqual([
					"scripts/alpha.sandbox.ts",
					"scripts/zeta.sandbox.ts",
				]);
				expect(first.map(({ compiled }) => digest(compiled.javascript))).toEqual(
					second.map(({ compiled }) => digest(compiled.javascript)),
				);
				for (const result of first) {
					expect(result.compiled.javascript).toContain("shared-value");
					expect(result.compiled.javascript).toContain('from "@ryot-app/plugin-kit/effect"');
					expect(result.compiled.javascript).not.toContain('from "../shared/value"');
					expect(Object.keys(result.compiled).sort()).toEqual(["format", "javascript", "manifest"]);
				}
				expect(first.map(({ compiled }) => compiled.manifest.runtimeImports)).toEqual([
					["@ryot-app/plugin-kit/effect", "effect"],
					["@ryot-app/plugin-kit/effect", "effect"],
				]);
				expect(first[0]?.compiled.javascript).not.toContain(
					'from "@ryot-app/plugin-backend-sdk/wire"',
				);
				expect(first[0]?.compiled.manifest.requiredPluginConfigKeys).toEqual([]);
				expect(first[0]?.compiled.manifest.capabilities).toEqual([]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects runtime import facts authored in a definition",
		() =>
			Effect.gen(function* () {
				const failure = yield* compilePluginSandboxSourceEntries(
					{
						"entry.sandbox.ts": `
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";

export default defineOperation({
  name: "Authored imports",
  slug: "authored-imports",
  runtimeImports: [],
  input: Schema.Struct({}),
  output: Schema.Null,
  run: () => Effect.succeed({ output: null }),
});
`,
					},
					[{ kind: "operation", entry: "entry.sandbox.ts" }],
				).pipe(Effect.flip);
				expect(failure.diagnostics.some(({ code }) => code === "TS2353")).toBe(true);
			}),
		testTimeout,
	);

	test.effect(
		"compiles direct operation, workflow, and automation declarations",
		() =>
			Effect.gen(function* () {
				const operation = `
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

export default defineOperation({
	name: "Operation",
	slug: "operation",
	input: Schema.Struct({}),
	output: Schema.String,
	run: () => Effect.die("unused"),
});
`;
				const automation = `
import { defineAutomation } from "@ryot-app/plugin-backend-sdk/automation";
import { Effect } from "@ryot-app/plugin-kit/effect";

export default defineAutomation({
	name: "Automation",
	slug: "automation",
	trigger: {
		targets: [
			{ resource: "event", operation: "create", entitySchemaSlug: "item", eventSchemaSlug: "progress" },
		],
		inputProjection: { event: { compareProperties: [], properties: [] } },
	},
	run: () => Effect.die("unused"),
});
`;
				const workflow = `
import { defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";

export default defineWorkflow({
	name: "Workflow",
	slug: "workflow",
	input: Schema.Struct({}),
	output: Schema.String,
	run: () => Effect.succeed({ output: "unused" }),
});
`;
				const compiled = yield* compilePluginSandboxSourceEntries(
					{
						"workflow.sandbox.ts": workflow,
						"operation.sandbox.ts": operation,
						"automation.sandbox.ts": automation,
					},
					[
						{ kind: "operation", entry: "operation.sandbox.ts" },
						{ kind: "automation", entry: "automation.sandbox.ts" },
						{ kind: "workflow", entry: "workflow.sandbox.ts" },
					],
				);

				expect(compiled.map(({ compiled: { manifest } }) => manifest.kind)).toEqual([
					"automation",
					"operation",
					"workflow",
				]);
				expect(compiled[0]?.compiled.manifest).toMatchObject({
					capabilities: [],
					inputProjection: { event: { properties: [], compareProperties: [] } },
				});
				const workflowBundle = compiled.find(({ entry }) => entry === "workflow.sandbox.ts");
				expect(workflowBundle).toBeDefined();
				const javascript = workflowBundle?.compiled.javascript ?? "";
				const importedSchemaBindings = new Set(
					Array.from(
						javascript.matchAll(
							/import\s*\{([^}]*)\}\s*from\s*["'](?:@ryot-app\/plugin-backend-sdk\/effect|effect)["'];/g,
						),
					).flatMap(([, bindings = ""]) =>
						bindings.split(",").flatMap((binding) => {
							const [imported, local = imported] = binding.trim().split(/\s+as\s+/);
							return imported === "Schema" && local ? [local] : [];
						}),
					),
				);
				const usedSchemaBindings = Array.from(javascript.matchAll(/\b(Schema\d*)\s*\./g)).flatMap(
					([, binding]) => (binding ? [binding] : []),
				);
				expect(usedSchemaBindings.length).toBeGreaterThan(0);
				expect(usedSchemaBindings.every((binding) => importedSchemaBindings.has(binding))).toBe(
					true,
				);
			}),
		testTimeout,
	);

	test.effect(
		"rejects ambient nondeterminism in workflow-reachable source",
		() =>
			Effect.gen(function* () {
				const source = `
import { defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";
import { nondeterministic } from "./shared";

export default defineWorkflow({
	name: "Workflow",
	slug: "workflow",
	input: Schema.Struct({}),
	output: Schema.Null,
	run: () => {
		void Date();
		void new Date();
		void Date.now();
		void Math.random();
		void crypto.randomUUID();
		void crypto.getRandomValues(new Uint8Array(1));
		void performance.now();
		nondeterministic();
		return Effect.succeed({ output: null });
	},
});
`;
				const shared = `
export const nondeterministic = () => globalThis.Math.random();
`;
				const failure = yield* compilePluginSandboxSourceEntries(
					{ "shared.ts": shared, "workflow.sandbox.ts": source },
					[{ kind: "workflow", entry: "workflow.sandbox.ts" }],
				).pipe(Effect.flip);

				expect(failure.diagnostics).toHaveLength(8);
				expect(failure.diagnostics.every(({ code }) => code === "RYOT_WORKFLOW_DETERMINISM")).toBe(
					true,
				);
				expect(failure.diagnostics.map(({ message }) => message).join("\n")).toContain("Date.now");
				expect(failure.diagnostics.map(({ message }) => message).join("\n")).toContain(
					"Math.random",
				);
				expect(failure.diagnostics.map(({ message }) => message).join("\n")).toContain(
					"crypto.randomUUID",
				);
			}),
		testTimeout,
	);

	test.effect(
		"accepts deterministic workflow date parsing and inert nondeterministic text",
		() =>
			Effect.gen(function* () {
				const source = `
import { defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";

export default defineWorkflow({
	name: "Workflow",
	slug: "workflow",
	input: Schema.Struct({ timestamp: Schema.String }),
	output: Schema.Struct({ iso: Schema.String, parsed: Schema.Number, utc: Schema.Number }),
	run: (input) => {
		// Date.now() and Math.random() in comments are inert.
		const text = "crypto.randomUUID()";
		void text;
		return Effect.succeed({
			output: {
				iso: new Date(input.timestamp).toISOString(),
				parsed: Date.parse(input.timestamp),
				utc: Date.UTC(2024, 0, 1),
			},
		});
	},
});
`;
				const compiled = yield* compilePluginSandboxSourceEntries(
					{ "workflow.sandbox.ts": source },
					[{ kind: "workflow", entry: "workflow.sandbox.ts" }],
				);

				expect(compiled[0]?.compiled.manifest.kind).toBe("workflow");
			}),
		testTimeout,
	);

	test.effect(
		"rejects unrestricted Effect imports in workflow-reachable source",
		() =>
			Effect.gen(function* () {
				const source = `
import { defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";
import { nondeterministic } from "./shared";

export default defineWorkflow({
	name: "Workflow",
	slug: "workflow",
	input: Schema.Struct({}),
	output: Schema.String,
	run: () => Effect.succeed({ output: nondeterministic }),
});
`;
				const shared = `
import { Effect } from "@ryot-app/plugin-kit/effect";
export const nondeterministic = typeof Effect.clockWith;
`;
				const failure = yield* compilePluginSandboxSourceEntries(
					{ "shared.ts": shared, "workflow.sandbox.ts": source },
					[{ kind: "workflow", entry: "workflow.sandbox.ts" }],
				).pipe(Effect.flip);

				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						code: "RYOT_WORKFLOW_DETERMINISM",
						message: stringContaining("@ryot-app/plugin-backend-sdk/workflow"),
					}),
				]);
			}),
		testTimeout,
	);

	// Namespace imports and wildcard re-exports of the neutral Effect module carry its unrestricted
	// `Effect` without naming it, so the rule refuses both forms outright.
	test.effect.each([
		{
			label: "namespace",
			shared: `
import * as Sdk from "@ryot-app/plugin-kit/effect";
export const nondeterministic = typeof Sdk.Effect.clockWith;
`,
		},
		{
			label: "re-export",
			shared: `
export * from "@ryot-app/plugin-kit/effect";
export const nondeterministic = "";
`,
		},
	])(
		"rejects $label access to unrestricted Effect in workflow-reachable source",
		({ shared }) =>
			Effect.gen(function* () {
				const source = `
import { defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";
import { nondeterministic } from "./shared";

export default defineWorkflow({
	name: "Workflow",
	slug: "workflow",
	input: Schema.Struct({}),
	output: Schema.String,
	run: () => Effect.succeed({ output: nondeterministic }),
});
`;
				const failure = yield* compilePluginSandboxSourceEntries(
					{ "shared.ts": shared, "workflow.sandbox.ts": source },
					[{ kind: "workflow", entry: "workflow.sandbox.ts" }],
				).pipe(Effect.flip);

				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						code: "RYOT_WORKFLOW_DETERMINISM",
						message: stringContaining("@ryot-app/plugin-backend-sdk/workflow"),
					}),
				]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects workflow helpers that differ from the plugin declaration",
		() =>
			Effect.gen(function* () {
				const source = `
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

export default defineOperation({
	name: "Operation",
	slug: "operation",
	input: Schema.Struct({}),
	output: Schema.String,
	run: () => Effect.die("unused"),
});
`;
				const failure = yield* compilePluginSandboxSourceEntries({ "entry.sandbox.ts": source }, [
					{ kind: "workflow", entry: "entry.sandbox.ts" },
				]).pipe(Effect.flip);

				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						code: "RYOT_DEFINITION",
						message: 'Plugin declaration kind "workflow" must use the matching definition helper',
					}),
				]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects a provider without a details operation",
		() =>
			Effect.gen(function* () {
				const failure = yield* compilePluginSandboxSourceEntries(
					{ "provider.sandbox.ts": providerSource("", `search: () => Effect.die("unused")`) },
					[{ kind: "provider", entry: "provider.sandbox.ts" }],
				).pipe(Effect.flip);

				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						code: "RYOT_DEFINITION",
						message:
							'The provider definition\'s operations must be an object literal of standard operations, including "details"',
					}),
				]);
			}),
		testTimeout,
	);

	test.effect(
		"derives one provider script with its operations in standard order",
		() =>
			Effect.gen(function* () {
				const [compiled] = yield* derivePluginSandboxScripts(
					{
						"backend/providers/record/catalog/provider.sandbox.ts": providerSource(
							"",
							`related: () => Effect.succeed({ entities: [], coverage: { status: "complete" as const } }),
		details: () => Effect.die("unused"),`,
						),
					},
					{},
				);
				expect(compiled?.script).toMatchObject({
					kind: "provider",
					name: "record.catalog",
					slug: "record.catalog",
					providerOperations: ["details", "related"],
				});
			}),
		testTimeout,
	);

	test.effect(
		"runs an operation in a provider's directory as the provider its path spells",
		() =>
			Effect.gen(function* () {
				const derived = yield* derivePluginSandboxScripts(
					{
						"backend/operations/plain.sandbox.ts": script("plain", "", "Effect.succeed(1)"),
						"backend/providers/record/catalog/trending.sandbox.ts": script(
							"record.catalog.trending",
							"",
							"Effect.succeed(1)",
						),
					},
					{},
				);
				expect(derived.map((output) => output.script)).toEqual<unknown>([
					objectContaining({ slug: "plain", kind: "operation" }),
					objectContaining({ providerSlug: "record.catalog", slug: "record.catalog.trending" }),
				]);
				expect(derived[0]?.script).not.toHaveProperty("providerSlug");
			}),
		testTimeout,
	);

	test.effect(
		"preserves provider search options metadata",
		() =>
			Effect.gen(function* () {
				const searchOptionsSchema = {
					unknownKeys: "strict",
					fields: {
						passRawQuery: {
							type: "boolean",
							label: { key: "test.pass-raw-query" },
							description: "Pass the query without modification",
						},
					},
				} as const;
				const compiled = yield* compilePluginSandboxSourceEntries(
					{
						"provider.sandbox.ts": providerSource(
							`searchOptionsSchema: { unknownKeys: "strict", fields: { passRawQuery: { type: "boolean", label: { key: "test.pass-raw-query" }, description: "Pass the query without modification" } } },`,
							`details: () => Effect.die("unused"), search: () => Effect.die("unused")`,
						),
					},
					[{ kind: "provider", entry: "provider.sandbox.ts" }],
				);

				const compiledManifest = compiled[0]?.compiled.manifest;
				if (compiledManifest?.kind !== "provider") {
					throw new Error("Expected a compiled provider manifest");
				}
				expect(compiledManifest.searchOptionsSchema).toEqual(searchOptionsSchema);
			}),
		testTimeout,
	);

	test.effect(
		"compiles each provider operation into a module without the other operations' code but with side-effect imports",
		() =>
			Effect.gen(function* () {
				const [derived] = yield* derivePluginSandboxScripts(
					{
						"backend/providers/record/catalog/setup.ts": 'console.info("setupMarker");\n',
						"backend/providers/record/catalog/search.ts": providerOperationModule("search"),
						"backend/providers/record/catalog/details.ts": providerOperationModule("details"),
						"backend/providers/record/catalog/provider.sandbox.ts": `import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import "./setup";
import { details } from "./details";
import { search } from "./search";

export default defineProvider({
	slug: "record.catalog",
	entitySchema: "record",
	name: { key: "test.provider" },
	information: { source: "Test source" },
	operations: { search, details },
});
`,
					},
					{},
				);
				if (!derived) {
					throw new Error("Expected a compiled provider");
				}
				expect(derived.script).toMatchObject({ providerOperations: ["details", "search"] });
				expect(
					derived.modules.map(({ operation, compiled: { javascript } }) => ({
						operation,
						setup: javascript.includes("setupMarker"),
						search: javascript.includes("searchOnlyField"),
						details: javascript.includes("detailsOnlyField"),
					})),
				).toEqual([
					{ setup: true, details: true, search: false, operation: "details" },
					{ setup: true, search: true, details: false, operation: "search" },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"preserves selected translation schemas and fields in generated metadata",
		() =>
			Effect.gen(function* () {
				const translationInputs = { record: [], "record-part": ["parentExternalId", "position"] };
				const [compiled] = yield* derivePluginSandboxScripts(
					{
						"backend/providers/record/catalog/provider.sandbox.ts": providerSource(
							`translationInputs: { record: [], "record-part": ["parentExternalId", "position"] },`,
							`details: () => Effect.die("unused"), translate: () => Effect.succeed({})`,
						),
					},
					{},
				);
				if (!compiled) {
					throw new Error("Expected a compiled provider");
				}
				expect(
					compiled.modules.map(({ operation, compiled: { manifest } }) => ({
						manifest,
						operation,
					})),
				).toMatchObject([
					{
						operation: "details",
						manifest: { translationInputs, providerOperations: ["details"] },
					},
					{
						operation: "translate",
						manifest: { translationInputs, providerOperations: ["translate"] },
					},
				]);
				expect(declaredScriptMetadata(compiled.script)).toMatchObject({
					translationInputs,
					providerOperations: ["details", "translate"],
				});
				expect(
					yield* Schema.decodeEffect(SandboxScriptMetadata)(
						declaredScriptMetadata(compiled.script),
					),
				).toMatchObject({ translationInputs });
			}),
		testTimeout,
	);

	for (const [fields, operations, message] of [
		[
			"translationInputs: { record: [] },",
			`details: () => Effect.die("unused")`,
			"A provider declares translationInputs exactly when it has a translate operation",
		],
		[
			"",
			`details: () => Effect.die("unused"), translate: () => Effect.succeed({})`,
			"A provider declares translationInputs exactly when it has a translate operation",
		],
		[
			`relatedInputs: { "record-part": { properties: [], groups: [{ relationshipSchemaSlug: "parts", direction: "incoming", synchronization: "authoritative" }] } },`,
			`details: () => Effect.die("unused")`,
			"Only a provider with a related operation may declare relatedInputs",
		],
	] as const) {
		test.effect(
			`rejects inconsistent provider inputs: ${message}`,
			() =>
				Effect.gen(function* () {
					const failure = yield* compilePluginSandboxSourceEntries(
						{ "provider.sandbox.ts": providerSource(fields, operations) },
						[{ kind: "provider", entry: "provider.sandbox.ts" }],
					).pipe(Effect.flip);
					expect(failure.diagnostics).toEqual<unknown>([
						objectContaining({ message, code: "RYOT_MANIFEST" }),
					]);
				}),
			testTimeout,
		);
	}

	test.effect(
		"preserves related inputs on related providers",
		() =>
			Effect.gen(function* () {
				const relatedInputs = {
					"record-part": {
						properties: ["position"],
						groups: [
							{
								direction: "incoming",
								synchronization: "authoritative",
								relationshipSchemaSlug: "person-to-record-part",
							},
						],
					},
				};
				const [compiled] = yield* derivePluginSandboxScripts(
					{
						"backend/providers/record/catalog/provider.sandbox.ts": providerSource(
							`relatedInputs: { "record-part": { properties: ["position"], groups: [{ direction: "incoming", synchronization: "authoritative", relationshipSchemaSlug: "person-to-record-part" }] } },`,
							`details: () => Effect.die("unused"), related: () => Effect.die("unused")`,
						),
					},
					{},
				);
				if (!compiled) {
					throw new Error("Expected a compiled related provider");
				}
				expect(
					yield* Schema.decodeEffect(SandboxScriptMetadata)(
						declaredScriptMetadata(compiled.script),
					),
				).toMatchObject({ relatedInputs });
			}),
		testTimeout,
	);

	test.effect(
		"rejects a manifest value that is an imported identifier",
		() =>
			Effect.gen(function* () {
				const shared = `
export const TYPE_CHOICES = [
	{ value: "red", label: { key: "test.red" } },
	{ value: "blue", label: { key: "test.blue" } },
] as const;
`;
				const source = providerSource(
					`searchOptionsSchema: {
		unknownKeys: "strict",
		fields: {
			typeNames: {
				label: { key: "test.types" },
				type: "enum-array",
				description: "Only include records that have every selected type",
				choices: { kind: "static", values: TYPE_CHOICES },
			},
		},
	},`,
					`details: () => Effect.die("unused"), search: () => Effect.die("unused")`,
				).replace(
					'import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";',
					'import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";\n\nimport { TYPE_CHOICES } from "./shared";',
				);
				const failure = yield* compilePluginSandboxSourceEntries(
					{ "shared.ts": shared, "record-search.sandbox.ts": source },
					[{ kind: "provider", entry: "record-search.sandbox.ts" }],
				).pipe(Effect.flip);

				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({
						code: "RYOT_MANIFEST",
						file: "record-search.sandbox.ts",
						message: "Manifest values must be JSON-safe literals",
					}),
				]);
			}),
		testTimeout,
	);

	const sharedRootScript = `
import { Effect } from "@ryot-app/plugin-kit/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Schema } from "@ryot-app/plugin-kit/effect";

import { rowSlug } from "../shared/row";

export default defineOperation({
	name: "Operation",
	slug: "operation",
	output: Schema.String,
	input: Schema.Struct({}),
	run: () => Effect.succeed({ output: rowSlug }),
});
`;

	test.effect(
		"compiles a backend entry that imports a shared source",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compilePluginSandboxSourceEntries(
					{
						"backend/operation.sandbox.ts": sharedRootScript,
						"shared/row.ts": `
import { Schema } from "@ryot-app/plugin-kit/effect";
import { IsoDateString } from "@ryot-app/plugin-kit/ryotql";
import { EntitySchemaSlug } from "@ryot-app/plugin-kit/schema";

export const Row = Schema.Struct({ at: IsoDateString, slug: EntitySchemaSlug });
export const rowSlug = "shared-row";
`,
					},
					[{ kind: "operation", entry: "backend/operation.sandbox.ts" }],
				);

				const javascript = compiled[0]?.compiled.javascript ?? "";
				expect(javascript).toContain("shared-row");
				expect(javascript).toContain('from "@ryot-app/plugin-kit/ryotql"');
				expect(javascript).not.toContain('from "../shared/row"');
				expect(compiled[0]?.compiled.manifest.runtimeImports).toContain(
					"@ryot-app/plugin-kit/ryotql",
				);
				expect(compiled[0]?.compiled.manifest.runtimeImports).toEqual([
					"@ryot-app/plugin-kit/effect",
					"@ryot-app/plugin-kit/ryotql",
					"effect",
				]);
			}),
		testTimeout,
	);

	test.effect(
		"compiles shared sources that import the neutral compression shim",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compilePluginSandboxSourceEntries(
					{
						"shared/compression.ts": `
import { deflateSync, inflateSync } from "@ryot-app/plugin-kit/compression";

export const compressionAvailable = [deflateSync, inflateSync].length === 2;
`,
						"backend/operation.sandbox.ts": `
import { Effect } from "@ryot-app/plugin-kit/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Schema } from "@ryot-app/plugin-kit/effect";

import { compressionAvailable } from "../shared/compression";

export default defineOperation({
	slug: "operation",
	name: "Operation",
	input: Schema.Struct({}),
	output: Schema.Boolean,
	run: () => Effect.succeed({ output: compressionAvailable }),
});
`,
					},
					[{ kind: "operation", entry: "backend/operation.sandbox.ts" }],
				);

				expect(compiled[0]?.compiled.manifest.runtimeImports).toContain(
					"@ryot-app/plugin-kit/compression",
				);
			}),
		testTimeout,
	);

	test.effect(
		"compiles shared record normalization imported by a backend entry",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compilePluginSandboxSourceEntries(
					{
						"shared/value-kinds.ts": 'export type ValueKind = "count";',
						"shared/record-values.ts": `
import { roundHalfUp } from "@ryot-app/plugin-kit/schema";
import type { ValueKind } from "./value-kinds";

export const normalizeRecordValue = (kind: ValueKind, value: number) =>
	kind === "count" ? roundHalfUp(value, 2) : value;
`,
						"backend/operation.sandbox.ts": `
import { Effect } from "@ryot-app/plugin-kit/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Schema } from "@ryot-app/plugin-kit/effect";

import { normalizeRecordValue } from "../shared/record-values";

export default defineOperation({
	name: "Operation",
	slug: "operation",
	input: Schema.Struct({}),
	output: Schema.Number,
	run: () => Effect.succeed({ output: normalizeRecordValue("count", 1.23456) }),
});
`,
					},
					[{ kind: "operation", entry: "backend/operation.sandbox.ts" }],
				);

				const javascript = compiled[0]?.compiled.javascript ?? "";
				expect(javascript).toContain("Number.EPSILON");
				expect(javascript).not.toContain('from "../shared/record-values"');
				expect(javascript).not.toContain('from "./value-kinds"');
			}),
		testTimeout,
	);

	test.effect(
		"resolves extensionless, JavaScript-to-TypeScript, and type-only local imports",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compilePluginSandboxSourceEntries(
					{
						"shared/types.ts": "export type Label = string;",
						"shared/row.ts": 'export const rowSlug = "resolved-local-import";',
						"backend/operation.sandbox.ts": sharedRootScript
							.replace(
								'import { rowSlug } from "../shared/row";',
								'import type { Label } from "../shared/types";\nimport { rowSlug } from "../shared/row.js";\nconst checked: Label = rowSlug;',
							)
							.replace("Effect.succeed(rowSlug)", "Effect.succeed(checked)"),
					},
					[{ kind: "operation", entry: "backend/operation.sandbox.ts" }],
				);

				const javascript = compiled[0]?.compiled.javascript ?? "";
				expect(javascript).toContain("resolved-local-import");
				expect(javascript).not.toContain("../shared/row.js");
				expect(javascript).not.toContain("../shared/types");
			}),
		testTimeout,
	);

	test.effect(
		"rejects a shared source that imports the sandbox SDK",
		() =>
			Effect.gen(function* () {
				const failure = yield* compilePluginSandboxSourceEntries(
					{
						"backend/operation.sandbox.ts": sharedRootScript,
						"shared/row.ts": `
import { CHANGE_SET_LIMITS } from "@ryot-app/plugin-backend-sdk/core";

export const rowSlug = "shared-row";
`,
					},
					[{ kind: "operation", entry: "backend/operation.sandbox.ts" }],
				).pipe(Effect.flip);

				expect(failure.diagnostics).toHaveLength(1);
				expect(failure.diagnostics[0]?.code).toBe("RYOT_IMPORT");
				expect(failure.diagnostics[0]?.message).toContain("@ryot-app/plugin-backend-sdk/core");
				expect(failure.diagnostics[0]?.message).toContain("plugin shared sources");
			}),
		testTimeout,
	);

	test.effect(
		"rejects a shared source that imports a backend source",
		() =>
			Effect.gen(function* () {
				const failure = yield* compilePluginSandboxSourceEntries(
					{
						"backend/operation.sandbox.ts": sharedRootScript,
						"backend/label.ts": 'export const label = "backend-label";',
						"shared/row.ts": `
import { label } from "../backend/label";

export const rowSlug = label;
`,
					},
					[{ kind: "operation", entry: "backend/operation.sandbox.ts" }],
				).pipe(Effect.flip);

				expect(failure.diagnostics).toHaveLength(1);
				expect(failure.diagnostics[0]?.code).toBe("RYOT_IMPORT");
				expect(failure.diagnostics[0]?.message).toContain("../backend/label");
				expect(failure.diagnostics[0]?.message).toContain("plugin shared sources");
			}),
		testTimeout,
	);
});

const messageCatalog = Object.fromEntries(
	Array.from({ length: 5000 }, (_, index) => [
		`home.generated-item-${index}`,
		[{ value: "name", type: 1 as const }],
	]),
);

const messageEntry = (call: string) =>
	script(
		"messages",
		'import { catalogMessage } from "./shared/messages.generated";',
		`Effect.succeed(${call})`,
	);

it.layer(compilerPlatformLayer)("generated plugin message builder", (test) => {
	test.effect(
		"types messages from the catalog without holding the builder to the source limit",
		() =>
			Effect.gen(function* () {
				const [compiled] = yield* derivePluginSandboxScripts(
					{
						"messages.sandbox.ts": messageEntry(
							'catalogMessage("home.generated-item-4999", { name: "Ada" })',
						),
					},
					messageCatalog,
				);
				expect(compiled?.script.entry).toBe("messages.sandbox.ts");

				const failure = yield* derivePluginSandboxScripts(
					{
						"messages.sandbox.ts": messageEntry(
							'catalogMessage("home.generated-item-4999", { name: 1 })',
						),
					},
					messageCatalog,
				).pipe(Effect.flip);
				expect(failure).toEqual<unknown>(
					objectContaining({ diagnostics: [objectContaining({ file: "messages.sandbox.ts" })] }),
				);
			}),
		testTimeout,
	);

	test.effect(
		"rejects an authored builder source",
		() =>
			Effect.gen(function* () {
				const failure = yield* derivePluginSandboxScripts(
					{
						"shared/messages.generated.ts": "export const catalogMessage = () => null;",
						"messages.sandbox.ts": messageEntry('catalogMessage("home.generated-item-0")'),
					},
					messageCatalog,
				).pipe(Effect.flip);
				expect(failure).toEqual<unknown>(
					objectContaining({
						diagnostics: [
							objectContaining({
								code: "RYOT_PLUGIN_SOURCE",
								file: "shared/messages.generated.ts",
							}),
						],
					}),
				);
			}),
		testTimeout,
	);
});

const activityWorkflow = `
import { defineOperationReference, defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";

const child = defineOperationReference({ operationSlug: "child", input: Schema.Struct({}), output: Schema.Unknown });
export default defineWorkflow({
  name: "Parent",
  slug: "workflow.parent",
  input: Schema.Struct({}),
  output: Schema.Unknown,
  run: (_input, step) =>
    Effect.gen(function* () {
      return { output: yield* step.activity("child", child, {}) };
    }),
});
`;

const activityChild = `
import { Effect } from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

export default defineOperation({
  name: "Child",
  slug: "child",
  input: Schema.Struct({}),
  output: Schema.Unknown,
  run: () => Effect.succeed({ output: null }),
});
`;

const workflowChild = `
import { defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";

export default defineWorkflow({
  name: "Child",
  slug: "child",
  input: Schema.Struct({}),
  output: Schema.Unknown,
  run: () => Effect.succeed({ output: null }),
});
`;

it.layer(compilerPlatformLayer)("workflow activity targets", (test) => {
	test.effect(
		"accepts operations as step.activity targets and rejects any other kind",
		() =>
			Effect.gen(function* () {
				const compiled = yield* derivePluginSandboxScripts(
					{ "child.sandbox.ts": activityChild, "parent.sandbox.ts": activityWorkflow },
					messageCatalog,
				);
				expect(compiled.map((output) => output.script.slug)).toEqual(["child", "workflow.parent"]);
				expect(compiled[0]?.script).toMatchObject({ kind: "operation" });

				const failure = yield* derivePluginSandboxScripts(
					{ "child.sandbox.ts": workflowChild, "parent.sandbox.ts": activityWorkflow },
					messageCatalog,
				).pipe(Effect.flip);
				expect(failure).toEqual<unknown>(
					objectContaining({
						diagnostics: [
							objectContaining({
								code: "RYOT_DEPENDENCY",
								file: "parent.sandbox.ts",
								message: stringContaining('"child" must be defined with defineOperation'),
							}),
						],
					}),
				);
			}),
		testTimeout,
	);
});
