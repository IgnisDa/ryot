import {
	defineExecutableAlternatives,
	defineOperationReference,
} from "@ryot-app/plugin-backend-sdk/workflow";

import { FitnessStageInput, FitnessStageResult } from "./schemas";

const stageReference = <const Slug extends string>(operationSlug: Slug) =>
	defineOperationReference({ operationSlug, input: FitnessStageInput, output: FitnessStageResult });

export const fitnessParsers = defineExecutableAlternatives({
	stage: "settings",
	id: "source-parser",
	references: {
		"import.hevy": stageReference("import.hevy"),
		"import.open-scale": stageReference("import.open-scale"),
		"import.strong-app": stageReference("import.strong-app"),
	},
});
