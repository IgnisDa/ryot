import { Schema } from "@ryot-io/plugin-kit/effect";
import { defineQueryContract } from "@ryot-io/plugin-kit/ryotql";

import { catalogMessage } from "./messages.generated";

export const GreetInput = Schema.Struct({ name: Schema.NonEmptyString });
export const GreetOutput = Schema.Struct({ greeting: Schema.String });

export const greetQuery = defineQueryContract({
	result: { greetings: GreetOutput },
	parameters: {
		fields: {
			name: {
				type: "string",
				description: "Name to greet",
				validation: { minLength: 1, required: true },
				label: catalogMessage("query-parameter.name"),
			},
		},
	},
});
