import { Effect } from "@ryot-app/plugin-backend-sdk/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

import { FitnessStageInput, FitnessStageOutput } from "./schemas";
import { runFitnessStage } from "./shared";

export default defineOperation({
	input: FitnessStageInput,
	slug: "import.open-scale",
	output: FitnessStageOutput,
	name: "Collect OpenScale import",
	run: (input) => runFitnessStage("open_scale", input).pipe(Effect.map((output) => ({ output }))),
});
