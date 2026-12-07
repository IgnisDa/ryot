import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { FitnessStageInput, FitnessStageOutput } from "./schemas";
import { runFitnessStage } from "./shared";

export default defineOperation({
	slug: "import.hevy",
	input: FitnessStageInput,
	output: FitnessStageOutput,
	name: "Collect Hevy import",
	run: (input) => runFitnessStage("hevy", input).pipe(Effect.map((output) => ({ output }))),
});
