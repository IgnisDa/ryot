import { expect } from "bun:test";

import { compileBuiltInSandboxEntry } from "@ryot-io/plugin-build/backend/builtins";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

const entry = `
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { value } from "./helper";

export default defineOperation({
	slug: "builtin.operation",
	name: "Built-in operation",
	input: Schema.Struct({}),
	output: Schema.String,
	run: () => Effect.succeed({ output: value }),
});
`;
it.layer(compilerPlatformLayer)("compileBuiltInSandboxEntry", (test) => {
	test.effect("compiles a trusted operation with a relative helper into one ESM module", () =>
		Effect.gen(function* () {
			const result = yield* compileBuiltInSandboxEntry({
				entry: "operation.sandbox.ts",
				files: {
					"operation.sandbox.ts": entry,
					"helper.ts": 'export const value = "resolved-id";',
				},
			});

			expect(result.compiled.format).toBe(1);
			expect(result.compiled.manifest).toEqual({
				capabilities: [],
				kind: "operation",
				slug: "builtin.operation",
				oauthConnectionFields: [],
				name: "Built-in operation",
				executableDependencies: [],
				requiredPluginConfigKeys: [],
				optionalPluginConfigKeys: [],
				runtimeImports: ["@ryot-io/plugin-kit/effect", "effect"],
			});
			expect(result.compiled.javascript).toContain("resolved-id");
			expect(result.compiled.javascript).not.toContain('from "./helper"');
			expect(result.compiled.javascript).toContain(
				"sourceMappingURL=data:application/json;base64,",
			);
		}),
	);
});
