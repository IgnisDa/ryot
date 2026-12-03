import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { FitnessStageInput, FitnessStageOutput } from "./schemas";
import { runFitnessStage } from "./shared";

export default defineOperation({
	input: FitnessStageInput,
	slug: "import.strong-app",
	output: FitnessStageOutput,
	name: "Collect Strong import",
	run: (input) => runFitnessStage("strong_app", input).pipe(Effect.map((output) => ({ output }))),
});
