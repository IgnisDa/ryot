import { expect } from "bun:test";

import { arrayContaining, objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { compilerPlatformLayer } from "../vite/platform";
import { compileSandboxPackageEntries } from "./builtins";
import { compileSandboxSource } from "./core";
import { validateSandboxCapabilities } from "./metadata";
import { compilePluginSandboxSourceEntries } from "./plugins";

const source = (run: string) => `
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { read } from "./shared";
export default defineOperation({ slug: "entry", name: "Entry", input: Schema.Struct({ key: Schema.String }), output: Schema.Unknown, run: ${run} });
`;

const workflowFilesystemSource = `
import { readArtifact } from "@ryot-io/plugin-backend-sdk/filesystem";
import { defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
export default defineWorkflow({ slug: "workflow", name: "Workflow", input: Schema.Struct({}), output: Schema.Null, run: () => readArtifact.pipe(Effect.as({ output: null })) });
`;

const listAll =
	"readAllPages((cursor) => host.listIntegrations(cursor === undefined ? {} : { cursor }))";

it.layer(compilerPlatformLayer)("execution dependency analysis", (test) => {
	test.effect.each([
		{ unrestricted: false, message: "Date.now", statement: "void Date.now();" },
		{ unrestricted: false, message: "Math.random", statement: "void Math.random();" },
		{ unrestricted: false, message: "DateTime.now", statement: "void DateTime.now;" },
		{ statement: "", unrestricted: true, message: "@ryot-io/plugin-backend-sdk/workflow" },
	])(
		"rejects workflow policy violations through source and package paths: $message",
		({ message, statement, unrestricted }) =>
			Effect.gen(function* () {
				const entry = `
import { defineWorkflow${unrestricted ? "" : ", Effect"} } from "@ryot-io/plugin-backend-sdk/workflow";
import { ${unrestricted ? "Effect, " : ""}${statement.includes("DateTime") ? "DateTime, " : ""}Schema } from "@ryot-io/plugin-kit/effect";
export default defineWorkflow({
  slug: "parity",
  name: "Parity", input: Schema.Struct({}), output: Schema.Null,
  run: () => { ${statement} return Effect.succeed({ output: null }); },
});
`;
				const standalone = yield* compileSandboxSource(entry).pipe(Effect.flip);
				const packaged = yield* compileSandboxPackageEntries(
					{ entry: "script.ts", files: { "script.ts": entry } },
					["script.ts"],
				).pipe(Effect.flip);
				expect(standalone.diagnostics).toEqual(packaged.diagnostics);
				expect(standalone.diagnostics).toEqual<unknown>([
					objectContaining({
						file: "script.ts",
						code: "RYOT_WORKFLOW_DETERMINISM",
						message: stringContaining(message),
					}),
				]);
			}),
		testTimeout,
	);

	test.effect(
		"accepts deterministic dates and inert nondeterministic text through both paths",
		() =>
			Effect.gen(function* () {
				const entry = `
import { defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
export default defineWorkflow({
  slug: "parity",
  name: "Parity", input: Schema.Struct({ timestamp: Schema.String }), output: Schema.String,
  run: ({ timestamp }) => {
    // Date.now() in a comment is inert.
    const text = "crypto.randomUUID()";
    return Effect.succeed({
      output: text + new Date(timestamp).toISOString() + Date.parse(timestamp) + Date.UTC(2024, 0, 1),
    });
  },
});
`;
				const standalone = yield* compileSandboxSource(entry);
				const packaged = yield* compileSandboxPackageEntries(
					{ entry: "script.ts", files: { "script.ts": entry } },
					["script.ts"],
				);
				expect(standalone.manifest.kind).toBe("workflow");
				expect(packaged[0]?.compiled.manifest).toEqual(standalone.manifest);
				expect(standalone.javascript).toContain("Date.parse");
			}),
		testTimeout,
	);

	test.effect.each(["policy", "workflow"])(
		"compiles a pure $0 helper without unused sibling effects through source and package paths",
		(kind) =>
			Effect.gen(function* () {
				const sourceEntry =
					kind === "policy"
						? `
import { defineAutomationPolicy, type AutomationPolicyResult } from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { readArtifact } from "@ryot-io/plugin-backend-sdk/filesystem";
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";

const allowed: AutomationPolicyResult = { action: "allow" };
export default defineAutomationPolicy({ slug: "pure-policy", name: "Pure policy", trigger: { targets: [{ owner: { kind: "self" }, resource: "event", operation: "create", entitySchemaSlug: "item", eventSchemaSlug: "progress" }], inputProjection: { event: { properties: [] } } }, run: ({ items }) => {
  const helpers = {
    nested: {
      pure: () => Effect.succeed(allowed),
      unusedHttp: (host: Pick<ScriptHost, "httpCall">) => host.httpCall("GET", "https://unused.example.com").pipe(Effect.as(allowed)),
    },
    filesystem: () => readArtifact.pipe(Effect.as(allowed)),
  };
  const { nested } = helpers;
  return nested.pure().pipe(Effect.map((decision) => ({
    items: items.map(({ itemIdentity }) => ({ itemIdentity, decision })),
  })));
} });
`
						: `
import { defineOperationReference, defineWorkflow, Effect, type WorkflowStep } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { readArtifact } from "@ryot-io/plugin-backend-sdk/filesystem";
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";

const reference = defineOperationReference({ operationSlug: "unused", input: Schema.Unknown, output: Schema.Null });
export default defineWorkflow({ slug: "pure-workflow", name: "Pure workflow", input: Schema.Struct({}), output: Schema.Null, run: () => {
  const helpers = {
    nested: {
      pure: () => Effect.succeed(null),
      unusedHttp: (host: Pick<ScriptHost, "httpCall">) => host.httpCall("GET", "https://unused.example.com"),
    },
    filesystem: () => readArtifact.pipe(Effect.as(null)),
    executable: (replay: WorkflowStep) => replay.activity("unused", reference, {}).pipe(Effect.as(null)),
  };
  const { nested } = helpers;
  return nested.pure().pipe(Effect.as({ output: null }));
} });
`;
				const packageEntry =
					kind === "policy"
						? `
import { defineAutomationPolicy } from "@ryot-io/plugin-backend-sdk/automation";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { helpers } from "./helpers";

export default defineAutomationPolicy({ slug: "pure-policy", name: "Pure policy", trigger: { targets: [{ owner: { kind: "self" }, resource: "event", operation: "create", entitySchemaSlug: "item", eventSchemaSlug: "progress" }], inputProjection: { event: { properties: [] } } }, run: ({ items }) => {
  const { nested } = helpers;
  return nested.pure().pipe(Effect.map((decision) => ({
    items: items.map(({ itemIdentity }) => ({ itemIdentity, decision })),
  })));
} });
`
						: `
import { defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { helpers } from "./helpers";

export default defineWorkflow({ slug: "pure-workflow", name: "Pure workflow", input: Schema.Struct({}), output: Schema.Null, run: () => {
  const { nested } = helpers;
  return nested.pure().pipe(Effect.as({ output: null }));
} });
`;
				const packageHelper =
					kind === "policy"
						? `
import { Effect } from "@ryot-io/plugin-kit/effect";
import { readArtifact } from "@ryot-io/plugin-backend-sdk/filesystem";
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
import type { AutomationPolicyResult } from "@ryot-io/plugin-backend-sdk/automation";

const allowed: AutomationPolicyResult = { action: "allow" };
export const helpers = {
  nested: {
    pure: () => Effect.succeed(allowed),
    unusedHttp: (host: Pick<ScriptHost, "httpCall">) => host.httpCall("GET", "https://unused.example.com").pipe(Effect.as(allowed)),
  },
  filesystem: () => readArtifact.pipe(Effect.as(allowed)),
};
`
						: `
import { defineOperationReference, Effect, type WorkflowStep } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
import { readArtifact } from "@ryot-io/plugin-backend-sdk/filesystem";
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";

const reference = defineOperationReference({ operationSlug: "unused", input: Schema.Unknown, output: Schema.Null });
export const helpers = {
  nested: {
    pure: () => Effect.succeed(null),
    unusedHttp: (host: Pick<ScriptHost, "httpCall">) => host.httpCall("GET", "https://unused.example.com"),
  },
  filesystem: () => readArtifact.pipe(Effect.as(null)),
  executable: (replay: WorkflowStep) => replay.activity("unused", reference, {}).pipe(Effect.as(null)),
};
`;
				const sourceCompiled = yield* compileSandboxSource(sourceEntry);
				const [packageCompiled] = yield* compileSandboxPackageEntries(
					{
						entry: "backend/entry.sandbox.ts",
						files: {
							"backend/helpers.ts": packageHelper,
							"backend/entry.sandbox.ts": packageEntry,
						},
					},
					["backend/entry.sandbox.ts"],
				);

				const emptyFacts = {
					capabilities: [],
					oauthConnectionFields: [],
					executableDependencies: [],
					requiredPluginConfigKeys: [],
					optionalPluginConfigKeys: [],
				};
				expect(sourceCompiled.manifest).toMatchObject(emptyFacts);
				expect(packageCompiled?.compiled.manifest).toMatchObject(emptyFacts);
			}),
		testTimeout,
	);

	test.effect.each([
		{
			form: "a destructured initializer",
			run: `const { items } = yield* ${listAll}; return { output: items.length };`,
		},
		{
			form: "an unread initializer",
			run: `const read = yield* ${listAll}; return { output: null };`,
		},
		{ form: "an expression statement", run: `yield* ${listAll}; return { output: null };` },
		{ form: "a return", run: `return yield* ${listAll}.pipe(Effect.as({ output: null }));` },
		{
			form: "an Effect.gen initializer",
			run: `const { items } = yield* Effect.gen(function* () { return yield* ${listAll}; }); return { output: items.length };`,
		},
	])(
		"infers host calls in a callback passed to an external helper from $form",
		({ run }) =>
			Effect.gen(function* () {
				const compiled = yield* compileSandboxSource(`
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { readAllPages } from "@ryot-io/plugin-kit/ryotql";
export default defineOperation({ slug: "entry", name: "Entry", input: Schema.Struct({}), output: Schema.Unknown, run: (_input, host) => Effect.gen(function* () {
  ${run}
}) });
`);
				expect(compiled.manifest.capabilities).toEqual(["listIntegrations"]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects an automation policy capability inferred through a host helper",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileSandboxSource(`
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
const request = (host: Pick<ScriptHost, "httpCall">) => host.httpCall("GET", "https://example.com");
export default defineOperation({ slug: "entry", name: "Entry", input: Schema.Struct({}), output: Schema.Unknown, run: (_input, host) => request(host).pipe(Effect.as({ output: null })) });
`);
				const diagnostic = validateSandboxCapabilities({
					...compiled.manifest,
					kind: "automation",
					automationType: "policy",
					inputProjection: { event: { properties: [] } },
				});
				expect(compiled.manifest.capabilities).toEqual(["httpCall"]);
				expect(diagnostic?.code).toBe("RYOT_CAPABILITY");
				expect(
					validateSandboxCapabilities({
						...compiled.manifest,
						capabilities: [],
						kind: "automation",
						automationType: "policy",
						inputProjection: { event: { properties: [] } },
						executableDependencies: [{ kind: "workflow", slug: "workflow" }],
					})?.code,
				).toBe("RYOT_CAPABILITY");
			}),
		testTimeout,
	);
	test.effect(
		"compiles a query with policy-safe capabilities and rejects any other or a workflow dependency",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compileSandboxSource(`
import { defineQuery } from "@ryot-io/plugin-backend-sdk/query";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineQueryContract } from "@ryot-io/plugin-kit/ryotql";
export default defineQuery({
  slug: "totals",
  name: "Totals",
  title: "Count settings",
  description: "Counts the user's settings",
  contract: defineQueryContract({ result: { totals: Schema.Struct({ count: Schema.Finite }) } }),
  run: (_input, host) =>
    host.getUserSettings().pipe(Effect.map((settings) => ({ totals: [{ count: Object.keys(settings).length }] }))),
});
`);
				expect(compiled.manifest).toMatchObject({
					kind: "query",
					capabilities: ["getUserSettings"],
				});
				expect(
					validateSandboxCapabilities({
						...compiled.manifest,
						capabilities: ["getUserSettings", "httpCall"],
					}),
				).toMatchObject({
					code: "RYOT_CAPABILITY",
					message: 'Queries cannot use the host capability "httpCall"',
				});
				expect(
					validateSandboxCapabilities({
						...compiled.manifest,
						executableDependencies: [{ kind: "workflow", slug: "workflow" }],
					}),
				).toMatchObject({ code: "RYOT_CAPABILITY", message: "Queries cannot depend on workflows" });
			}),
		testTimeout,
	);
	test.effect.each(["source", "package"] as const)(
		"rejects workflow filesystem capabilities through the $0 entrypoint",
		(entrypoint) =>
			Effect.gen(function* () {
				const failure = yield* (
					entrypoint === "source"
						? compileSandboxSource(workflowFilesystemSource).pipe(Effect.asVoid)
						: compileSandboxPackageEntries(
								{
									entry: "workflow.sandbox.ts",
									files: { "workflow.sandbox.ts": workflowFilesystemSource },
								},
								["workflow.sandbox.ts"],
							).pipe(Effect.asVoid)
				).pipe(Effect.flip);
				expect(failure.diagnostics).toEqual<unknown>(
					arrayContaining([objectContaining({ code: "RYOT_CAPABILITY" })]),
				);
			}),
		testTimeout,
	);
	test.effect.each(["single", "package"] as const)(
		"includes generated execution metadata in the $0 manifest size limit",
		(mode) =>
			Effect.gen(function* () {
				const keys = Array.from({ length: 200 }, (_, index) => `${index}-${"k".repeat(90)}`);
				const encodedKeys = yield* Schema.encodeEffect(
					Schema.fromJsonString(Schema.Array(Schema.String)),
				)(keys);
				const entry = source(
					`(_input, host) => host.getPluginConfig({ required: ${encodedKeys} }).pipe(Effect.as({ output: null }))`,
				).replace('import { read } from "./shared";', "");
				const failure = yield* (
					mode === "single"
						? compileSandboxSource(entry).pipe(Effect.asVoid)
						: compilePluginSandboxSourceEntries({ "backend/entry.sandbox.ts": entry }, [
								{ kind: "operation", entry: "backend/entry.sandbox.ts" },
							]).pipe(Effect.asVoid)
				).pipe(Effect.flip);
				expect(failure.diagnostics).toEqual<unknown>([
					objectContaining({ code: "RYOT_MANIFEST_SIZE" }),
				]);
			}),
		testTimeout,
	);
	test.effect(
		"rejects an unbounded executable target",
		() =>
			Effect.gen(function* () {
				const failure = yield* compilePluginSandboxSourceEntries(
					{
						"backend/root.sandbox.ts": `
import { defineOperationReference, defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
export default defineWorkflow({ slug: "root", name: "Root", input: Schema.Struct({ target: Schema.String }), output: Schema.String, run: (input, replay) => Effect.gen(function* () {
  return { output: yield* replay.activity("collect", defineOperationReference({ operationSlug: input.target, input: Schema.Unknown, output: Schema.String }), {}) };
}) });
`,
					},
					[{ kind: "workflow", entry: "backend/root.sandbox.ts" }],
				).pipe(Effect.flip);
				expect(
					failure.diagnostics.some(
						(diagnostic) =>
							diagnostic.code === "RYOT_DEPENDENCY" &&
							diagnostic.message.includes("finite literal slugs"),
					),
				).toBe(true);
			}),
		testTimeout,
	);
	test.effect(
		"rejects aliases of configuration methods",
		() =>
			Effect.gen(function* () {
				const failure = yield* compilePluginSandboxSourceEntries(
					{
						"backend/shared.ts": "export const read = () => null;",
						"backend/entry.sandbox.ts": source(
							'(_input, host) => { const getConfig = host.getPluginConfig; return getConfig({ required: ["token"] }).pipe(Effect.as({ output: null })); }',
						),
					},
					[{ kind: "operation", entry: "backend/entry.sandbox.ts" }],
				).pipe(Effect.flip);
				expect(
					failure.diagnostics.some(
						(diagnostic) =>
							diagnostic.code === "RYOT_DEPENDENCY" &&
							diagnostic.message.includes("aliases are unsupported"),
					),
				).toBe(true);
			}),
		testTimeout,
	);
	test.effect(
		"records bounded settings alternatives",
		() =>
			Effect.gen(function* () {
				const [result] = yield* compilePluginSandboxSourceEntries(
					{
						"backend/root.sandbox.ts": `
import { defineExecutableAlternatives, defineOperationReference, defineWorkflow, Effect, selectExecutable } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
const alternatives = defineExecutableAlternatives({ id: "collector", stage: "settings", references: {
  api: defineOperationReference({ operationSlug: "api", input: Schema.Unknown, output: Schema.String }),
  file: defineOperationReference({ operationSlug: "file", input: Schema.Unknown, output: Schema.String }),
} });
export default defineWorkflow({ slug: "root", name: "Root", input: Schema.Struct({ mode: Schema.String }), output: Schema.String, run: (input, replay) => Effect.gen(function* () {
  return { output: yield* replay.activity("collect", selectExecutable(alternatives, input.mode), {}) };
}) });
`,
					},
					[{ kind: "workflow", entry: "backend/root.sandbox.ts" }],
				);
				expect(result?.compiled.manifest.executableDependencies).toEqual([
					{
						slug: "api",
						kind: "operation",
						selection: { key: "api", id: "collector", stage: "settings" },
					},
					{
						slug: "file",
						kind: "operation",
						selection: { key: "file", id: "collector", stage: "settings" },
					},
				]);
			}),
		testTimeout,
	);

	test.effect(
		"records executable calls whose results are destructured or unused",
		() =>
			Effect.gen(function* () {
				const [result] = yield* compilePluginSandboxSourceEntries(
					{
						"backend/root.sandbox.ts": `
import { defineOperationReference, defineWorkflow, defineWorkflowReference, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";
const collect = defineOperationReference({ operationSlug: "collect", input: Schema.Unknown, output: Schema.Struct({ value: Schema.String }) });
const notify = defineWorkflowReference({ workflowSlug: "notify", input: Schema.Unknown, output: Schema.Null });
export default defineWorkflow({ slug: "root", name: "Root", input: Schema.Struct({}), output: Schema.String, run: (_input, replay) => Effect.gen(function* () {
  const { value } = yield* replay.activity("collect", collect, {});
  const unused = yield* replay.child("notify", notify, {});
  return { output: value };
}) });
`,
					},
					[{ kind: "workflow", entry: "backend/root.sandbox.ts" }],
				);
				expect(result?.compiled.manifest.executableDependencies).toEqual([
					{ slug: "collect", kind: "operation" },
					{ slug: "notify", kind: "workflow" },
				]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects destructured configuration method aliases",
		() =>
			Effect.gen(function* () {
				const failure = yield* compilePluginSandboxSourceEntries(
					{
						"backend/shared.ts": "export const read = () => null;",
						"backend/entry.sandbox.ts": source(
							'(_input, host) => { const { getPluginConfig: readConfig } = host; return readConfig({ required: ["token"] }).pipe(Effect.as({ output: null })); }',
						),
					},
					[{ kind: "operation", entry: "backend/entry.sandbox.ts" }],
				).pipe(Effect.flip);
				expect(
					failure.diagnostics.some(
						(diagnostic) =>
							diagnostic.code === "RYOT_DEPENDENCY" &&
							diagnostic.message.includes("aliases are unsupported"),
					),
				).toBe(true);
			}),
		testTimeout,
	);
	test.effect(
		"follows a default-exported helper expression",
		() =>
			Effect.gen(function* () {
				const [result] = yield* compilePluginSandboxSourceEntries(
					{
						"backend/entry.sandbox.ts": source(
							"(_input, host) => read(host).pipe(Effect.as({ output: null }))",
						).replace('import { read } from "./shared";', 'import read from "./shared";'),
						"backend/shared.ts": `
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
export default (host: Pick<ScriptHost, "getPluginConfig">) => host.getPluginConfig({ required: ["token"], optional: ["threshold"] });
`,
					},
					[{ kind: "operation", entry: "backend/entry.sandbox.ts" }],
				);
				expect(result?.compiled.manifest.requiredPluginConfigKeys).toEqual(["token"]);
				expect(result?.compiled.manifest.optionalPluginConfigKeys).toEqual(["threshold"]);
				expect(result?.compiled.manifest.capabilities).toEqual(["getPluginConfig"]);
			}),
		testTimeout,
	);
	test.effect(
		"follows the used helper and separates optional reads",
		() =>
			Effect.gen(function* () {
				const [result] = yield* compilePluginSandboxSourceEntries(
					{
						"backend/entry.sandbox.ts": source(
							"(_input, host) => read(host).pipe(Effect.as({ output: null }))",
						),
						"backend/shared.ts": `
import type { ScriptHost } from "@ryot-io/plugin-backend-sdk/core";
export const read = (host: Pick<ScriptHost, "getPluginConfig">) => host.getPluginConfig({ required: ["token"], optional: ["threshold"] });
export const unused = (host: Pick<ScriptHost, "getPluginConfig">) => host.getPluginConfig({ required: ["unused"] });
`,
					},
					[{ kind: "operation", entry: "backend/entry.sandbox.ts" }],
				);
				expect(result?.compiled.manifest.requiredPluginConfigKeys).toEqual(["token"]);
				expect(result?.compiled.manifest.optionalPluginConfigKeys).toEqual(["threshold"]);
				expect(result?.compiled.manifest.capabilities).toEqual(["getPluginConfig"]);
			}),
		testTimeout,
	);

	test.effect(
		"rejects a dynamic key with a source diagnostic",
		() =>
			Effect.gen(function* () {
				const error = yield* compilePluginSandboxSourceEntries(
					{
						"backend/shared.ts": "export const read = () => null;",
						"backend/entry.sandbox.ts": source(
							"(input, host) => host.getPluginConfig({ required: [input.key] }).pipe(Effect.as({ output: null }))",
						),
					},
					[{ kind: "operation", entry: "backend/entry.sandbox.ts" }],
				).pipe(Effect.flip);
				expect(
					error.diagnostics.some(
						(diagnostic) =>
							diagnostic.code === "RYOT_DEPENDENCY" && diagnostic.message.includes("finite"),
					),
				).toBe(true);
			}),
		testTimeout,
	);
});
