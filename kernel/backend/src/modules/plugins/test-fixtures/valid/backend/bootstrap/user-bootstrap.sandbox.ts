import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

export default defineOperation({
	output: Schema.Null,
	input: Schema.Unknown,
	name: "Fixture User Bootstrap",
	slug: "fixture.user-bootstrap",
	run: () => Effect.succeed({ output: null }),
});
