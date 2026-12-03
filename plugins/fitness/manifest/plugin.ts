import { CLIENT_API_VERSION, definePlugin } from "@ryot-app/contract/modules/plugins/manifest";
import { timezoneUploadInputSchema } from "@ryot-app/plugin-kit/import-inputs";

import {
	fitnessEntityPresentationSource,
	fitnessPresentationSource,
} from "../shared/entity-presentations";
import { catalogMessage } from "../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../shared/plugin-identity";
import { fitnessClientRoutes } from "../shared/workout-editor-routes";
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

const importDocs = (page: string) => ({ docsUrl: `https://docs.ryot.io/importing/${page}.html` });

const timezoneText = {
	label: catalogMessage("property.timezone"),
	hint: catalogMessage("property.timezone-hint"),
};

export const fitnessPlugin = definePlugin({
	crons: [],
	httpRateLimits: [],
	integrationProviders: [],
	savedViews: fitnessSavedViews(),
	queries: fitnessDeclaredQueries,
	configSchema: fitnessConfigSchema,
	signalSchemas: fitnessSignalSchemas(),
	calendarSources: fitnessCalendarSources(),
	userSettingsSchema: fitnessUserSettingsSchema,
	relationshipSchemas: fitnessRelationshipSchemas(),
	metadata: {
		version: "1.0.0",
		icon: "heart-pulse",
		packageId: PLUGIN_PACKAGE_ID,
		name: catalogMessage("plugin.name"),
		description: catalogMessage("plugin.description"),
	},
	entitySchemas: fitnessEntitySchemas.map((schema) => {
		const browse = fitnessBrowse(schema.slug);
		return browse === undefined ? schema : Object.assign({}, schema, { browse });
	}),
	workflows: [
		{ slug: "import", scriptSlug: "workflow.import" },
		{ slug: "import-application", scriptSlug: "workflow.import-application" },
		{ slug: "import-merge", scriptSlug: "workflow.import-merge" },
	],
	userBootstrap: [
		{
			slug: "initialize-workspace",
			description: "Initialize the user's fitness workspace",
			entities: [{ properties: {}, name: "Fitness Library", entitySchemaSlug: "fitness-library" }],
		},
	],
	memberships: [
		{
			slug: "fitness-library",
			memberEntitySchemaSlugs: ["exercise"],
			targetEntitySchemaSlug: "fitness-library",
			relationshipSchemaSlug: "in-fitness-library",
			join: {
				events: false,
				providerImport: true,
				entityCreate: ["exercise"],
				kernelCollectionAdd: false,
			},
		},
	],
	providers: [
		{
			rootEntitySchemaSlug: "exercise",
			slug: "exercise.free-exercise-db",
			information: { source: "free-exercise-db" },
			name: catalogMessage("provider.exercise-free-exercise-db.name"),
		},
		{
			rootEntitySchemaSlug: "exercise-target",
			slug: "exercise-target.fitness-catalog",
			information: { source: "fitness-catalog" },
			name: catalogMessage("provider.exercise-target-fitness-catalog.name"),
		},
		{
			rootEntitySchemaSlug: "exercise-equipment",
			slug: "exercise-equipment.fitness-catalog",
			information: { source: "fitness-catalog" },
			name: catalogMessage("provider.exercise-equipment-fitness-catalog.name"),
		},
	],
	hooks: [
		{
			position: 110,
			stage: "before",
			name: "Freeze workout taxonomy",
			slug: "fitness.workout-exercise",
			scriptSlug: "policy.workout-exercise",
			targets: (["create", "update"] as const).map((operation) => ({
				operation,
				resource: "event" as const,
				entitySchemaSlug: "exercise",
				eventSchemaSlug: "workout-exercise",
			})),
		},
		{
			position: 110,
			stage: "before",
			slug: "fitness.workout-set",
			name: "Normalize workout sets",
			scriptSlug: "policy.workout-set",
			targets: [
				{
					resource: "event",
					operation: "create",
					entitySchemaSlug: "exercise",
					eventSchemaSlug: "workout-set",
				},
				{
					resource: "event",
					operation: "update",
					entitySchemaSlug: "exercise",
					eventSchemaSlug: "workout-set",
				},
			],
		},
		{
			stage: "after",
			name: "Workout created",
			causationSources: ["api"],
			slug: "fitness.workout-created",
			scriptSlug: "automation.workout-created",
			targets: [
				{
					resource: "event",
					operation: "create",
					entitySchemaSlug: "workout",
					eventSchemaSlug: "workout-completed",
				},
			],
		},
		{
			stage: "after",
			slug: "fitness.notification",
			name: "Fitness notification",
			scriptSlug: "automation.fitness-notification",
			targets: [{ operation: "emit", resource: "signal", signalSchemaSlug: "workout.created" }],
			retry: {
				maxAttempts: 1,
				maxDelayMs: 60000,
				initialDelayMs: 1000,
				externalIdempotency: "none",
			},
		},
	],
	importSources: (
		[
			{
				slug: "hevy",
				workflowSlug: "import",
				exportHelp: importDocs("hevy"),
				name: catalogMessage("import-source.hevy.name"),
				description: catalogMessage("import-source.hevy.description"),
				inputSchema: timezoneUploadInputSchema(
					{
						allowedFileExtensions: ["csv"],
						description: "Hevy workout export CSV",
						label: catalogMessage("property.hevy-export"),
						hint: catalogMessage("property.hevy-export-hint"),
					},
					timezoneText,
				),
			},
			{
				slug: "strong_app",
				workflowSlug: "import",
				exportHelp: importDocs("strong-app"),
				name: catalogMessage("import-source.strong-app.name"),
				description: catalogMessage("import-source.strong-app.description"),
				inputSchema: timezoneUploadInputSchema(
					{
						allowedFileExtensions: ["csv"],
						description: "Strong App workout export CSV",
						label: catalogMessage("property.strong-app-export"),
						hint: catalogMessage("property.strong-app-export-hint"),
					},
					timezoneText,
				),
			},
			{
				slug: "open_scale",
				workflowSlug: "import",
				exportHelp: importDocs("open-scale"),
				name: catalogMessage("import-source.open-scale.name"),
				description: catalogMessage("import-source.open-scale.description"),
				inputSchema: timezoneUploadInputSchema(
					{
						allowedFileExtensions: ["csv"],
						description: "OpenScale measurements export CSV",
						label: catalogMessage("property.openscale-export"),
						hint: catalogMessage("property.openscale-export-hint"),
					},
					timezoneText,
				),
			},
		] as const
	).map((source) =>
		Object.assign({}, source, {
			plan: {
				selections: {
					"source-parser": {
						value: {
							hevy: "import.hevy",
							strong_app: "import.strong-app",
							open_scale: "import.open-scale",
						}[source.slug],
					},
				},
			},
		}),
	),
	client: {
		homeView: null,
		routes: fitnessClientRoutes,
		apiVersion: CLIENT_API_VERSION,
		analyticsSections: {
			fitness: {
				sortOrder: 20,
				icon: "dumbbell",
				exportName: "fitness-analytics",
				name: catalogMessage("analytics-section.fitness.name"),
			},
		},
		assistantStarters: [
			catalogMessage("assistant-starter.summarize-workouts"),
			catalogMessage("assistant-starter.strongest-lift-progress"),
			catalogMessage("assistant-starter.log-bodyweight"),
		],
		entities: {
			"measurement-metric": {
				listPresentation: "entity-row",
				gridPresentation: "entity-card",
				presentation: {
					owner: fitnessPresentationSource("measurement-metric").fields,
					entity: fitnessEntityPresentationSource("measurement-metric").fields,
				},
			},
			"workout-template": {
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
					owner: fitnessPresentationSource("exercise").fields,
					entity: fitnessEntityPresentationSource("exercise").fields,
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
		},
		exports: {
			"entity-row": {
				kind: "presentation",
				entry: "client/entity-row.ts",
				automaticEntityPresentations: false,
			},
			"workout-row": {
				kind: "presentation",
				entry: "client/workout-row.ts",
				automaticEntityPresentations: false,
			},
			"entity-card": {
				kind: "presentation",
				entry: "client/entity-card.ts",
				automaticEntityPresentations: false,
			},
			"workout-card": {
				kind: "presentation",
				entry: "client/workout-card.ts",
				automaticEntityPresentations: false,
			},
			"fitness-analytics": {
				kind: "analytics-section",
				automaticEntityPresentations: false,
				entry: "client/analytics/section.tsx",
			},
			workouts: {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/workouts/screen.tsx",
			},
			"fitness-home": {
				kind: "page",
				settingsSchema: { fields: {} },
				entry: "client/home/screen.tsx",
				automaticEntityPresentations: false,
			},
			"workout-detail": {
				kind: "page",
				settingsSchema: { fields: {} },
				entry: "client/workout/screen.tsx",
				automaticEntityPresentations: false,
			},
			measurements: {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/measurements/screen.tsx",
			},
			"exercise-detail": {
				kind: "page",
				settingsSchema: { fields: {} },
				entry: "client/exercise/screen.tsx",
				automaticEntityPresentations: false,
			},
			"workout-editor": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/workout-editor/page.tsx",
			},
			"exercise-editor": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/exercise-editor/page.tsx",
			},
			"workout-template-detail": {
				kind: "page",
				settingsSchema: { fields: {} },
				automaticEntityPresentations: false,
				entry: "client/workout-template/screen.tsx",
			},
		},
	},
});

export default fitnessPlugin;
