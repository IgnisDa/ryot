import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import type { JsonValue } from "@ryot-app/plugin-kit/schema";

import { value } from "../shared/value";

const typedValue: JsonValue = value;

export default defineOperation({
	name: "Alpha",
	slug: "alpha",
	output: Schema.String,
	input: Schema.Struct({}),
	run: () => Effect.succeed({ output: typedValue }),
});
