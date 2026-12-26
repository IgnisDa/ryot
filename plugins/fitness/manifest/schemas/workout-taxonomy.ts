import type { AuthoredSchemaText } from "@ryot-io/plugin-kit/manifest";
import type { AppPropertyDefinition, AuthoredPropertySchema } from "@ryot-io/plugin-kit/schema";
import { staticChoices } from "@ryot-io/plugin-kit/schema";

import { exerciseKinds } from "../../shared/exercise-kinds";
import { catalogMessage } from "../../shared/messages.generated";
import { exerciseTargetRoles } from "../../shared/taxonomy";

const reference: AppPropertyDefinition<AuthoredSchemaText> = {
	type: "string",
	validation: { required: true },
	label: catalogMessage("property.item"),
	description: "Retained taxonomy identity",
	reference: { required: true, kind: "entity-id" },
};

export const workoutOccurrenceKeyField: AppPropertyDefinition<AuthoredSchemaText> = {
	type: "integer",
	label: catalogMessage("property.item"),
	validation: { minimum: 0, required: true },
	description: "Stable exercise occurrence key within a workout",
};

export const workoutExercisePropertiesSchema: AuthoredPropertySchema = {
	unknownKeys: "strict",
	fields: {
		occurrenceKey: workoutOccurrenceKeyField,
		exerciseOrder: {
			type: "integer",
			validation: { minimum: 0, required: true },
			description: "Exercise occurrence position",
			label: catalogMessage("property.exercise-order"),
		},
		equipment: {
			type: "array",
			items: reference,
			validation: { required: true },
			description: "Frozen equipment identities",
			label: catalogMessage("property.recorded-equipment"),
		},
		exerciseKind: {
			type: "enum",
			validation: { required: true },
			description: "Kind at recording",
			choices: staticChoices(exerciseKinds),
			label: catalogMessage("property.recorded-kind"),
		},
		targets: {
			type: "array",
			validation: { required: true },
			description: "Frozen targets and roles",
			label: catalogMessage("property.recorded-targets"),
			items: {
				type: "object",
				unknownKeys: "strict",
				description: "Frozen target assignment",
				label: catalogMessage("property.target"),
				properties: {
					entityId: reference,
					role: {
						type: "enum",
						description: "Recorded target role",
						label: catalogMessage("property.role"),
						choices: staticChoices(exerciseTargetRoles),
					},
				},
			},
		},
	},
};
