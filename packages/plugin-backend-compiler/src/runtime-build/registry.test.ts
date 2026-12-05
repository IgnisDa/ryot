import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { SANDBOX_RUNTIME_REGISTRY } from "@ryot-app/plugin-backend-sdk/runtime-registry";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { compilerPlatformLayer } from "@ryot-app/vite-compiler/platform";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { compilePluginSandboxSourceEntries } from "../compiler-plugins";
import { resolveSandboxRuntimeRegistry } from "./registry";

it.layer(BunServices.layer)("resolveSandboxRuntimeRegistry", (test) => {
	test.effect(
		"derives trusted runtime versions and filenames from installed manifests",
		() =>
			Effect.gen(function* () {
				const dependencies = yield* resolveSandboxRuntimeRegistry(
					Bun.fileURLToPath(import.meta.url),
				);
				const byName = new Map(dependencies.map((dependency) => [dependency.name, dependency]));
				expect([...byName.keys()].sort()).toEqual([
					"cheerio",
					"compression",
					"dependency-runtime",
					"effect",
					"fast-xml-parser",
					"fflate",
					"filesystem",
					"languages",
					"markdown",
					"papaparse",
					"ryotql",
					"ryotql-execution",
					"youtubei",
				]);
				for (const entry of SANDBOX_RUNTIME_REGISTRY) {
					const dependency = byName.get(entry.name);
					expect(dependency, entry.name).toBeDefined();
					expect(dependency?.runtimeFile).toBe(`${entry.name}-${dependency?.version}.mjs`);
					expect(dependency).toMatchObject({
						name: entry.name,
						aliases: entry.aliases,
						sdkImport: entry.sdkImport,
						packageName: entry.packageName,
					});
				}
			}),
		testTimeout,
	);
});

it.layer(compilerPlatformLayer)("SDK runtime imports", (test) => {
	test.effect(
		"bundles SDK helpers and keeps their trusted runtime imports",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compilePluginSandboxSourceEntries(
					{
						"csv.sandbox.ts": `
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { parseCsvText } from "@ryot-app/plugin-backend-sdk/csv";
export default defineOperation({ slug: "csv", name: "CSV", input: Schema.String, output: Schema.Int, run: (input) => Effect.succeed({ output: parseCsvText(input).rows.length }) });
`,
						"rich.sandbox.ts": `
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { normalizeMarkdown } from "@ryot-app/plugin-backend-sdk/markdown";
export default defineOperation({ slug: "rich", name: "Rich", input: Schema.String, output: Schema.String, run: (input) => Effect.succeed({ output: normalizeMarkdown(input) }) });
`,
						"plain.sandbox.ts": `
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { escapeMarkdownText } from "@ryot-app/plugin-backend-sdk/markdown-text";
export default defineOperation({ slug: "plain", name: "Plain", input: Schema.String, output: Schema.String, run: (input) => Effect.succeed({ output: escapeMarkdownText(input) }) });
`,
						"recipe.sandbox.ts": `
import { executeRyotqlRecipe } from "@ryot-app/plugin-backend-sdk/core";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { entityReadRecipe } from "@ryot-app/plugin-kit/ryotql";
export default defineOperation({ slug: "recipe", name: "Recipe", input: Schema.String, output: Schema.Unknown, run: (entityId, host) => executeRyotqlRecipe(host.executeRyotql, entityReadRecipe, { entityIds: [entityId] }).pipe(Effect.map((output) => ({ output }))) });
`,
					},
					[
						{ kind: "operation", entry: "csv.sandbox.ts" },
						{ kind: "operation", entry: "plain.sandbox.ts" },
						{ kind: "operation", entry: "recipe.sandbox.ts" },
						{ kind: "operation", entry: "rich.sandbox.ts" },
					],
				);
				expect(
					compiled.map(({ entry, compiled: module }) => [entry, module.manifest.runtimeImports]),
				).toEqual([
					[
						"csv.sandbox.ts",
						["@ryot-app/plugin-backend-sdk/papaparse", "@ryot-app/plugin-kit/effect", "effect"],
					],
					["plain.sandbox.ts", ["@ryot-app/plugin-kit/effect", "effect"]],
					[
						"recipe.sandbox.ts",
						[
							"@ryot-app/plugin-backend-sdk/ryotql-execution",
							"@ryot-app/plugin-kit/effect",
							"@ryot-app/plugin-kit/ryotql",
							"effect",
						],
					],
					[
						"rich.sandbox.ts",
						["@ryot-app/plugin-backend-sdk/markdown", "@ryot-app/plugin-kit/effect", "effect"],
					],
				]);
				expect(
					compiled.map(({ entry, compiled: module }) => [entry, module.manifest.capabilities]),
				).toEqual([
					["csv.sandbox.ts", []],
					["plain.sandbox.ts", []],
					["recipe.sandbox.ts", ["executeRyotql"]],
					["rich.sandbox.ts", []],
				]);
			}),
		testTimeout,
	);
});
