import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";

import { value } from "../shared/value";

const typedValue: JsonValue = value;

export default defineOperation({
	name: "Alpha",
	slug: "alpha",
	output: Schema.String,
	input: Schema.Struct({}),
	run: () => Effect.succeed({ output: typedValue }),
});
