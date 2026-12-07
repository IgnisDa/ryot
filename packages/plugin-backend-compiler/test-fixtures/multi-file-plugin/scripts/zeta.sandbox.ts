import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema as PluginKitSchema, Schema } from "@ryot-io/plugin-kit/effect";

import { value } from "../shared/value";

export default defineOperation({
	name: "Zeta",
	slug: "zeta",
	input: Schema.Struct({}),
	output: PluginKitSchema.String,
	run: () => Effect.succeed({ output: value }),
});
