import { defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";

import { GreetInput, GreetOutput } from "../../shared/greet";

export default defineWorkflow({
	input: GreetInput,
	output: GreetOutput,
	slug: "workflow.greet",
	name: "Fixture greeting workflow",
	run: (input) => Effect.succeed({ output: { greeting: `Hello, ${input.name}` } }),
});
