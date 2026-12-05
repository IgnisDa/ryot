import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";
import { Effect } from "@ryot-app/plugin-kit/effect";

import { FitnessStageInput, FitnessStageOutput } from "./schemas";
import { runFitnessStage } from "./shared";

export default defineOperation({
	slug: "import.hevy",
	input: FitnessStageInput,
	output: FitnessStageOutput,
	name: "Collect Hevy import",
	run: (input) => runFitnessStage("hevy", input).pipe(Effect.map((output) => ({ output }))),
});
