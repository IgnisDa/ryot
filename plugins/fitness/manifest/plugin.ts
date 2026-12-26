import { definePlugin, publishingFields } from "@ryot-io/plugin-kit/manifest";

import {
	exercisePresentationSource,
	fitnessEntityPresentationSource,
	fitnessPresentationSource,
} from "../shared/entity-presentations";
import { fitnessLibraryMembership } from "../shared/library-recipes";
import { measurementMetricUnit } from "../shared/measurement-metrics";
import { measurementMetricProperties } from "../shared/measurement-properties";
import { catalogMessage } from "../shared/messages.generated";
import { measurementReadingLogContract } from "../shared/operation-contracts";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";
import { workoutPresentationSource } from "../shared/workout-list-recipes";
import { fitnessBrowse } from "./browse";
import { fitnessCalendarSources } from "./calendar-sources";
import { fitnessConfigSchema } from "./config";
import { fitnessDeclaredQueries } from "./queries";
import { fitnessSavedViews } from "./saved-views";
import { fitnessEntitySchemas } from "./schemas/entity";
import { fitnessRelationshipSchemas } from "./schemas/relationship";
import { fitnessSignalSchemas } from "./schemas/signal";
import { fitnessUserSettingsSchema } from "./schemas/user-settings";

export const fitnessPlugin = definePlugin({
	httpRateLimits: [],
	savedViews: fitnessSavedViews(),
	queries: fitnessDeclaredQueries,
	configSchema: fitnessConfigSchema,
	signalSchemas: fitnessSignalSchemas(),
	calendarSources: fitnessCalendarSources(),
	userSettingsSchema: fitnessUserSettingsSchema,
	relationshipSchemas: fitnessRelationshipSchemas(),
	httpOrigins: ["https://raw.githubusercontent.com"],
	metadata: {
		version: "1.0.0",
		icon: "heart-pulse",
		packageId: PLUGIN_PACKAGE_ID,
		name: catalogMessage("plugin.name"),
		description: catalogMessage("plugin.description"),
	},
	crons: [
		{
			slug: "exercise-library",
			scriptSlug: "exercise-library",
			schedule: { cron: "0 3 * * 1" },
			description: "Keep the free exercise library on the server",
		},
	],
	startingPoints: {
		routine: {
			icon: "dumbbell",
			title: catalogMessage("publishing.routine.title"),
			description: catalogMessage("publishing.routine.description"),
			sections: [{ kind: "item", entitySchemaSlug: "workout-template" }],
		},
	},
	entitySchemas: fitnessEntitySchemas.map((schema) => {
		const browse = fitnessBrowse(schema.slug);
		return Object.assign(
			{},
			schema,
			browse ? { browse } : {},
			schema.slug === "exercise" ? { library: fitnessLibraryMembership } : {},
		);
	}),
	memberships: [
		{
			slug: "fitness-library",
			memberEntitySchemaSlugs: ["exercise"],
			targetEntitySchemaSlug: "fitness-library",
			relationshipSchemaSlug: "in-fitness-library",
			join: {
				events: true,
				providerImport: true,
				entityCreate: ["exercise"],
				kernelCollectionAdd: false,
			},
		},
	],
	userBootstrap: [
		{
			slug: "initialize-workspace",
			description: "Initialize the user's fitness workspace",
			entities: [
				{ properties: {}, name: "Fitness Library", entitySchemaSlug: "fitness-library" },
				{
					name: "Weight",
					entitySchemaSlug: "measurement-metric",
					properties: measurementMetricProperties("weight", measurementMetricUnit("weight")),
				},
			],
		},
	],
	client: {
		homeView: null,
		capabilities: ["haptics", "scheduled-alerts", "keep-awake", "live-activities"],
		assistantStarters: [
			catalogMessage("assistant-starter.summarize-workouts"),
			catalogMessage("assistant-starter.strongest-lift-progress"),
			catalogMessage("assistant-starter.log-bodyweight"),
		],
		gettingStarted: {
			workout: {
				sortOrder: 30,
				opens: { kind: "route", path: "/workouts/new" },
				title: catalogMessage("getting-started.workout.title"),
				completedBy: { kind: "entity", schemaSlug: "workout" },
				action: catalogMessage("getting-started.workout.action"),
			},
		},
		trackers: {
			"all-workout-templates": { search: ["workout-template"] },
			"all-exercises": {
				search: ["exercise"],
				providerSearch: true,
				name: catalogMessage("saved-view.all-exercises.name"),
			},
			"all-workouts": {
				suggested: true,
				search: ["workout"],
				capturePath: "/workouts/new",
				name: catalogMessage("saved-view.all-workouts.name"),
			},
			"all-measurements": {
				suggested: true,
				action: measurementReadingLogContract.operationSlug,
				search: ["measurement-metric", "measurement-entry"],
				name: catalogMessage("saved-view.all-measurements.name"),
			},
		},
		entities: {
			"measurement-metric": {
				detailPage: "measurements",
				listPresentation: "entity-row",
				gridPresentation: "entity-card",
				presentation: {
					owner: fitnessPresentationSource("measurement-metric").fields,
					entity: fitnessEntityPresentationSource("measurement-metric").fields,
				},
			},
			workout: {
				detailPage: "workout-detail",
				listPresentation: "workout-row",
				gridPresentation: "workout-card",
				presentation: {
					settings: true,
					owner: workoutPresentationSource().fields,
					ownerIncludes: workoutPresentationSource().include,
					entity: fitnessEntityPresentationSource("workout").fields,
				},
			},
			"workout-template": {
				createRoute: "/templates/new",
				listPresentation: "entity-row",
				gridPresentation: "entity-card",
				detailPage: "workout-template-detail",
				presentation: {
					owner: fitnessPresentationSource("workout-template").fields,
					entity: fitnessEntityPresentationSource("workout-template").fields,
				},
			},
			exercise: {
				createRoute: "/exercises/new",
				detailPage: "exercise-detail",
				listPresentation: "entity-row",
				gridPresentation: "entity-card",
				presentation: {
					owner: exercisePresentationSource().fields,
					ownerIncludes: exercisePresentationSource().include,
					...publishingFields(fitnessEntityPresentationSource("exercise"), {
						image: "presentationImage",
					}),
				},
			},
		},
		exports: {
			"entity-row": {
				kind: "presentation",
				automaticEntityPresentations: false,
				entry: "client/entries/entity-row.ts",
			},
			"workout-row": {
				kind: "presentation",
				automaticEntityPresentations: false,
				entry: "client/entries/workout-row.ts",
			},
			"entity-card": {
				kind: "presentation",
				automaticEntityPresentations: false,
				entry: "client/entries/entity-card.ts",
			},
			"workout-card": {
				kind: "presentation",
				automaticEntityPresentations: false,
				entry: "client/entries/workout-card.ts",
			},
			workouts: {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/workouts/screen.tsx",
			},
			"workout-detail": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/workout/screen.tsx",
			},
			measurements: {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/measurements/screen.tsx",
			},
			"exercise-detail": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/exercise/screen.tsx",
			},
			"fitness-home": {
				kind: "page",
				routes: ["/"],
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/home/screen.tsx",
			},
			"workout-template-detail": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/workout-template/screen.tsx",
			},
			"exercise-editor": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/exercise-editor/page.tsx",
				routes: ["/exercises/new", "/exercises/$exerciseId/edit"],
			},
			"fitness-analytics": {
				kind: "analytics-section",
				automaticEntityPresentations: false,
				entry: "client/entries/analytics/section.tsx",
				sections: {
					fitness: {
						sortOrder: 20,
						icon: "dumbbell",
						name: catalogMessage("analytics-section.fitness.name"),
					},
				},
			},
			"fitness-home-start-workout": {
				kind: "home-section",
				automaticEntityPresentations: false,
				entry: "client/entries/home-sections/start-workout.tsx",
				sections: {
					"start-workout": {
						sortOrder: 15,
						icon: "dumbbell",
						name: catalogMessage("home-section.start-workout.name"),
					},
				},
			},
			"workout-editor": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/entries/workout-editor/page.tsx",
				routes: [
					"/workouts/new",
					"/templates/new",
					"/workout-editor",
					"/workouts/$workoutId/edit",
					"/workouts/$workoutId/repeat",
					"/templates/$templateId/edit",
					"/templates/$templateId/start",
					"/workouts/$workoutId/create-template",
				],
			},
		},
	},
});

export default fitnessPlugin;
