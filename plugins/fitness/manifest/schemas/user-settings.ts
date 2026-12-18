import type { AuthoredPropertySchema } from "@ryot-io/plugin-kit/schema";
import { staticChoices } from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "../../shared/messages.generated";
import { energyUnits, type UnitSystem, unitSystems } from "../../shared/workout-units";

const unitSystemMessages = {
	metric: catalogMessage("choice.metric"),
	imperial: catalogMessage("choice.imperial"),
} as const satisfies Record<UnitSystem, unknown>;

export const fitnessUserSettingsSchema: AuthoredPropertySchema = {
	unknownKeys: "strict",
	fields: {
		muteSounds: {
			position: 5,
			type: "boolean",
			defaultValue: false,
			validation: { required: true },
			label: catalogMessage("property.mute-sounds"),
			hint: catalogMessage("property.mute-sounds-hint"),
			description: "Mute workout action and timer sounds",
		},
		dropRestTime: {
			position: 3,
			type: "integer",
			defaultValue: 0,
			validation: { minimum: 0, required: true },
			label: catalogMessage("property.drop-set-rest"),
			hint: catalogMessage("property.drop-set-rest-hint"),
			description: "Default drop set rest in seconds; zero disables rest",
		},
		weeklyWorkoutGoal: {
			position: 9,
			type: "integer",
			validation: { minimum: 1, maximum: 14 },
			label: catalogMessage("property.weekly-workout-goal"),
			hint: catalogMessage("property.weekly-workout-goal-hint"),
			description: "Workouts you aim to complete each week; Home tracks progress",
		},
		normalRestTime: {
			position: 1,
			type: "integer",
			defaultValue: 60,
			validation: { minimum: 0, required: true },
			label: catalogMessage("property.normal-set-rest"),
			hint: catalogMessage("property.normal-set-rest-hint"),
			description: "Default normal set rest in seconds; zero disables rest",
		},
		warmUpRestTime: {
			position: 2,
			type: "integer",
			defaultValue: 0,
			validation: { minimum: 0, required: true },
			label: catalogMessage("property.warm-up-set-rest"),
			hint: catalogMessage("property.warm-up-set-rest-hint"),
			description: "Default warm-up set rest in seconds; zero disables rest",
		},
		failureRestTime: {
			position: 4,
			type: "integer",
			defaultValue: 0,
			validation: { minimum: 0, required: true },
			label: catalogMessage("property.failure-set-rest"),
			hint: catalogMessage("property.failure-set-rest-hint"),
			description: "Default failure set rest in seconds; zero disables rest",
		},
		promptForRestTimer: {
			position: 6,
			type: "boolean",
			defaultValue: false,
			validation: { required: true },
			label: catalogMessage("property.prompt-for-rest-timer"),
			hint: catalogMessage("property.prompt-for-rest-timer-hint"),
			description: "Ask before starting a rest timer when a set is confirmed",
		},
		energyUnit: {
			position: 8,
			type: "enum",
			defaultValue: "kcal",
			validation: { required: true },
			choices: staticChoices(energyUnits),
			label: catalogMessage("property.energy-unit"),
			hint: catalogMessage("property.energy-unit-hint"),
			description: "Display energy in kcal or kJ; recorded energy stays in kcal",
		},
		startTimerForDurationExercises: {
			position: 7,
			type: "boolean",
			defaultValue: true,
			validation: { required: true },
			label: catalogMessage("property.use-duration-countdowns"),
			hint: catalogMessage("property.use-duration-countdowns-hint"),
			description: "Offer a countdown when a duration-based set has a planned duration",
		},
		unitSystem: {
			position: 0,
			type: "enum",
			defaultValue: "metric",
			validation: { required: true },
			label: catalogMessage("property.display-units"),
			choices: staticChoices(unitSystems, (system) => unitSystemMessages[system]),
			description:
				"Display weights and distances in metric or imperial units; storage stays metric",
		},
	},
};
