import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { SANDBOX_RUNTIME_REGISTRY } from "@ryot-app/plugin-backend-sdk/runtime-registry";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { pluginBackendCompilerPlatformLayer } from "../compiler-platform";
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

it.layer(pluginBackendCompilerPlatformLayer)("SDK runtime imports", (test) => {
	test.effect(
		"bundles SDK helpers and keeps their trusted runtime imports",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compilePluginSandboxSourceEntries(
					{
						"csv.sandbox.ts": `
import { defineManifest, defineScript } from "@ryot-app/plugin-backend-sdk/driver";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { parseCsvText } from "@ryot-app/plugin-backend-sdk/csv";
export const manifest = defineManifest({ kind: "script", slug: "csv", name: "CSV" });
export default defineScript({ manifest, input: Schema.String, output: Schema.Int, run: (input) => Effect.succeed(parseCsvText(input).rows.length) });
`,
						"rich.sandbox.ts": `
import { defineManifest, defineScript } from "@ryot-app/plugin-backend-sdk/driver";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { normalizeMarkdown } from "@ryot-app/plugin-backend-sdk/markdown";
export const manifest = defineManifest({ kind: "script", slug: "rich", name: "Rich" });
export default defineScript({ manifest, input: Schema.String, output: Schema.String, run: (input) => Effect.succeed(normalizeMarkdown(input)) });
`,
						"plain.sandbox.ts": `
import { defineManifest, defineScript } from "@ryot-app/plugin-backend-sdk/driver";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { escapeMarkdownText } from "@ryot-app/plugin-backend-sdk/markdown-text";
export const manifest = defineManifest({ kind: "script", slug: "plain", name: "Plain" });
export default defineScript({ manifest, input: Schema.String, output: Schema.String, run: (input) => Effect.succeed(escapeMarkdownText(input)) });
`,
					},
					[
						{ kind: "script", entry: "csv.sandbox.ts" },
						{ kind: "script", entry: "plain.sandbox.ts" },
						{ kind: "script", entry: "rich.sandbox.ts" },
					],
				);
				expect(
					compiled.map(({ entry, compiled: module }) => [entry, module.manifest.runtimeImports]),
				).toEqual([
					[
						"csv.sandbox.ts",
						["@ryot-app/plugin-backend-sdk/effect", "@ryot-app/plugin-backend-sdk/papaparse"],
					],
					["plain.sandbox.ts", ["@ryot-app/plugin-backend-sdk/effect"]],
					[
						"rich.sandbox.ts",
						["@ryot-app/plugin-backend-sdk/effect", "@ryot-app/plugin-backend-sdk/markdown"],
					],
				]);
				for (const { compiled: module } of compiled) {
					expect(module.manifest.capabilities).toEqual([]);
				}
			}),
		testTimeout,
	);
});
