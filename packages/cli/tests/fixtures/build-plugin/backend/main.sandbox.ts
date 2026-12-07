import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

export default defineOperation({
	name: "Main",
	slug: "main",
	output: Schema.String,
	input: Schema.Struct({}),
	run: () => Effect.succeed({ output: "initial" }),
});
