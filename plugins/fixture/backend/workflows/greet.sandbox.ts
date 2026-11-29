import { defineManifest, defineWorkflow, Effect } from "@ryot-app/plugin-backend-sdk/workflow";

import { GreetInput, GreetOutput } from "../../shared/greet";

export const manifest = defineManifest({
	kind: "workflow",
	slug: "workflow.greet",
	name: "Fixture greeting workflow",
});

export default defineWorkflow({
	manifest,
	input: GreetInput,
	output: GreetOutput,
	run: (input) => Effect.succeed({ output: { greeting: `Hello, ${input.name}` } }),
});
