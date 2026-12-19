import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";
import { Effect } from "@ryot-io/plugin-kit/effect";

import { FitnessStageInput, FitnessStageOutput } from "./schemas";
import { runFitnessStage } from "./shared";

export default defineOperation({
	input: FitnessStageInput,
	slug: "import.open-scale",
	output: FitnessStageOutput,
	name: "Collect OpenScale import",
	run: (input) => runFitnessStage("open_scale", input).pipe(Effect.map((output) => ({ output }))),
});
