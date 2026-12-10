import { expect } from "bun:test";

import { objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { compilerPlatformLayer } from "@ryot-io/vite-compiler/platform";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { compilePluginManifestModule, compilePluginPackage } from "./compiler-plugin-manifest";
import { pluginPackageCatalog, pluginPackageFiles } from "./plugin-package.test-support";

const manifestImporting = (specifier: string) =>
	compilePluginManifestModule(
		{
			...pluginPackageFiles,
			"manifest/plugin.ts": `import * as imported from "${specifier}";\n\nexport default { imported };\n`,
		},
		pluginPackageCatalog,
	).pipe(Effect.flip);

it.layer(compilerPlatformLayer)("plugin manifest module", (test) => {
	test.effect(
		"compiles the manifest with its manifest, shared and generated message imports and no source map",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compilePluginManifestModule(
					pluginPackageFiles,
					pluginPackageCatalog,
				);
				expect(compiled.format).toBe(1);
				expect(compiled.runtimeImports).toEqual(["effect"]);
				expect(compiled.javascript).toContain('"test/package"');
				expect(compiled.javascript).toContain('"plugin.name"');
				expect(compiled.javascript).not.toContain("sourceMappingURL");
			}),
		testTimeout,
	);

	test.effect(
		"rejects backend SDK and out-of-region imports",
		() =>
			Effect.gen(function* () {
				for (const specifier of [
					"@ryot-io/plugin-backend-sdk/http",
					"../backend/operations/echo.sandbox",
				]) {
					expect(yield* manifestImporting(specifier)).toEqual<unknown>(
						objectContaining({
							diagnostics: [
								objectContaining({
									code: "RYOT_IMPORT",
									file: "manifest/plugin.ts",
									message: stringContaining("plugin manifest sources"),
								}),
							],
						}),
					);
				}
			}),
		testTimeout,
	);

	test.effect(
		"compiles a package's scripts and manifest from their own regions",
		() =>
			Effect.gen(function* () {
				const compiled = yield* compilePluginPackage(pluginPackageFiles, pluginPackageCatalog);
				expect(compiled.scripts).toEqual<unknown>([
					objectContaining({ slug: "echo", entry: "backend/operations/echo.sandbox.ts" }),
				]);
				expect(compiled.compiledScripts.map(({ entry }) => entry)).toEqual([
					"backend/operations/echo.sandbox.ts",
				]);
				expect(compiled.manifestModule.javascript).toContain('"plugin.name"');
			}),
		testTimeout,
	);
});
