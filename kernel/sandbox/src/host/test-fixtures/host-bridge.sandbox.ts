import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

export default defineOperation({
	name: "Host bridge fixture",
	slug: "host-bridge-fixture",
	output: Schema.Unknown,
	input: Schema.Struct({}),
	run: (_input, host) =>
		Effect.gen(function* () {
			const config = yield* host.getPluginConfig({ required: ["fixtureValue"] });
			const cached = yield* host.getCachedValue("fixture-key");
			yield* host.setCachedValue("fixture-key", { ready: true }, 60);
			const response = yield* host.httpCall("GET", "https://example.com/fixture");
			return { output: { cached, config, response } };
		}),
});
