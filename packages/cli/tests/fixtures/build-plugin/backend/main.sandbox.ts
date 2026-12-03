import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";

export default defineOperation({
	name: "Main",
	slug: "main",
	output: Schema.String,
	input: Schema.Struct({}),
	run: () => Effect.succeed({ output: "initial" }),
});
