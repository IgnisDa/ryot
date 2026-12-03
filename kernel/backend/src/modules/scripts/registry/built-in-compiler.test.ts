import { expect } from "bun:test";

import { compileBuiltInSandboxEntry } from "@ryot-app/plugin-backend-compiler/builtins";
import { compilerPlatformLayer } from "@ryot-app/vite-compiler/platform";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

const entry = `
import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";
import { value } from "./helper";

export default defineProvider({
	slug: "builtin.provider",
	entitySchema: "record",
	name: { key: "test.provider" },
	information: { source: "Built-in" },
	operations: {
		details: () => Effect.die("unused"),
		resolve: () => Effect.succeed({ externalId: value }),
	},
});
`;

it.layer(compilerPlatformLayer)("compileBuiltInSandboxEntry", (test) => {
	test.effect("compiles a trusted provider with a relative helper into one ESM module", () =>
		Effect.gen(function* () {
			const result = yield* compileBuiltInSandboxEntry({
				entry: "provider.sandbox.ts",
				files: { "provider.sandbox.ts": entry, "helper.ts": 'export const value = "resolved-id";' },
			});

			expect(result.compiled.format).toBe(1);
			expect(result.compiled.manifest).toEqual({
				kind: "provider",
				capabilities: [],
				slug: "builtin.provider",
				name: "builtin.provider",
				oauthConnectionFields: [],
				executableDependencies: [],
				requiredPluginConfigKeys: [],
				optionalPluginConfigKeys: [],
				providerOperations: ["details", "resolve"],
				runtimeImports: ["@ryot-app/plugin-backend-sdk/effect", "effect"],
			});
			expect(result.compiled.javascript).toContain("resolved-id");
			expect(result.compiled.javascript).not.toContain('from "./helper"');
			expect(result.compiled.javascript).toContain(
				"sourceMappingURL=data:application/json;base64,",
			);
		}),
	);
});
