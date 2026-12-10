import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";

export default defineOperation({
	output: Schema.Null,
	input: Schema.Unknown,
	name: "Fixture User Bootstrap",
	slug: "fixture.user-bootstrap",
	run: () => Effect.succeed({ output: null }),
});
