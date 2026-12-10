import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { GreetInput, GreetOutput } from "../../shared/greet";

export default defineOperation({
	slug: "greet",
	input: GreetInput,
	output: GreetOutput,
	name: "Fixture greeting",
	run: (input) => Effect.succeed({ output: { greeting: `Hello, ${input.name}` } }),
	public: {
		auth: "user",
		title: "Greet",
		demoAccess: "allowed",
		hints: { readOnly: true, idempotent: true, destructive: false },
		description:
			"Return a greeting for the supplied nonempty name without reading or changing stored data.",
	},
});
