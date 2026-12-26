import { expect } from "bun:test";

import { objectContaining, stringContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { compilerPlatformLayer } from "../vite/platform";
import { compilePluginManifestModule } from "./plugin-manifest";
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
});
