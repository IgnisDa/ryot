import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import type { JsonValue } from "@ryot-app/plugin-backend-sdk/wire";

import { value } from "../shared/value";

const typedValue: JsonValue = value;

export default defineOperation({
	name: "Alpha",
	slug: "alpha",
	output: Schema.String,
	input: Schema.Struct({}),
	run: () => Effect.succeed({ output: typedValue }),
});
