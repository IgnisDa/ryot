import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { FitnessStageInput, FitnessStageOutput } from "./schemas";
import { runFitnessStage } from "./shared";

export default defineOperation({
	input: FitnessStageInput,
	slug: "import.strong-app",
	output: FitnessStageOutput,
	name: "Collect Strong import",
	run: (input) => runFitnessStage("strong_app", input).pipe(Effect.map((output) => ({ output }))),
});
