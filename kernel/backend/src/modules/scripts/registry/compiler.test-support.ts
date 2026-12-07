import { SandboxCompilationFailure } from "@ryot-io/contract/modules/scripts/schemas";
import { assert } from "@ryot-io/testing/assert";
import { Effect } from "effect";

import { SandboxCompiler } from "./compiler";

export const validSandboxSource = `
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

export default defineOperation({
  name: "Plain value",
  slug: "plain-value",
  output: Schema.Number,
  run: (input) => Effect.succeed({ output: input.value }),
  input: Schema.Struct({ value: Schema.Number }),
});
`;

export const compileSandboxSourceForTest = Effect.fnUntraced(function* (source: string) {
	const compiler = yield* SandboxCompiler;
	return yield* compiler.compile(source);
});

export const compilationFailureForTest = Effect.fnUntraced(function* (source: string) {
	const failure = yield* compileSandboxSourceForTest(source).pipe(Effect.flip);
	assert(failure instanceof SandboxCompilationFailure);
	return failure;
});
