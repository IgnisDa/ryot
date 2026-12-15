import { expect } from "bun:test";

import { AuthoredPluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { parsePropertyValuesSafe } from "@ryot-io/contract/schema/property-values";
import { assert } from "@ryot-io/testing/assert";
import { anyOf } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import hevyDefinition from "../backend/imports/hevy.sandbox";
import openScaleDefinition from "../backend/imports/open-scale.sandbox";
import settingsDefinition from "../backend/imports/settings.sandbox";
import strongAppDefinition from "../backend/imports/strong-app.sandbox";
import { catalogMessage } from "../shared/messages.generated";
import { fitnessClientRoutes } from "../shared/workout-editor-routes";
import { declaredManifest } from "../tests/declared-manifest";
import { FitnessCreateImportRunBody } from "./import-sources";
import { fitnessPlugin } from "./plugin";

const hevyManifest = hevyDefinition.manifest;
const openScaleManifest = openScaleDefinition.manifest;
const settingsManifest = settingsDefinition.manifest;
const strongAppManifest = strongAppDefinition.manifest;

const expectedImportSources = [
	{
		slug: "hevy",
		label: catalogMessage("property.hevy-export"),
		hint: catalogMessage("property.hevy-export-hint"),
		docsUrl: "https://docs.ryot.io/importing/hevy.html",
		description: catalogMessage("import-source.hevy.description"),
	},
	{
		slug: "strong_app",
		label: catalogMessage("property.strong-app-export"),
		hint: catalogMessage("property.strong-app-export-hint"),
		docsUrl: "https://docs.ryot.io/importing/strong-app.html",
		description: catalogMessage("import-source.strong-app.description"),
	},
	{
		slug: "open_scale",
		label: catalogMessage("property.openscale-export"),
		hint: catalogMessage("property.openscale-export-hint"),
		docsUrl: "https://docs.ryot.io/importing/open-scale.html",
		description: catalogMessage("import-source.open-scale.description"),
	},
] as const;

it("provides complete Fitness preference defaults without creating exercise overrides", () => {
	expect(
		parsePropertyValuesSafe({ properties: {}, propertiesSchema: fitnessPlugin.userSettingsSchema }),
	).toEqual({
		success: true,
		data: {
			dropRestTime: 0,
			warmUpRestTime: 0,
			muteSounds: false,
			normalRestTime: 60,
			failureRestTime: 0,
			energyUnit: "kcal",
			unitSystem: "metric",
			promptForRestTimer: false,
			startTimerForDurationExercises: true,
		},
	});
	const membership = fitnessPlugin.relationshipSchemas.find(
		({ slug }) => slug === "in-fitness-library",
	);
	assert(membership);
	expect(
		parsePropertyValuesSafe({ properties: {}, propertiesSchema: membership.propertiesSchema }),
	).toEqual({ data: {}, success: true });
});

it.effect(
	"declares the complete fitness-owned source",
	() =>
		Effect.gen(function* () {
			yield* Schema.decodeEffect(AuthoredPluginManifest)(fitnessPlugin);
			expect(fitnessPlugin.entitySchemas.map(({ slug }) => slug)).toEqual([
				"fitness-library",
				"exercise",
				"exercise-target",
				"exercise-equipment",
				"workout",
				"workout-template",
				"measurement-entry",
				"measurement-metric",
			]);
			expect(fitnessPlugin.relationshipSchemas.map(({ slug }) => slug)).toEqual([
				"in-fitness-library",
				"measurement-metric-pinned",
				"exercise-targets",
				"exercise-uses-equipment",
				"workout-repeated-from",
				"workout-to-workout-template",
			]);
			expect(
				fitnessPlugin.entitySchemas.flatMap((schema) =>
					"editor" in schema ? [[schema.slug, schema.editor]] : [],
				),
			).toEqual([
				[
					"exercise",
					{
						relationships: [
							{ direction: "outgoing", slug: "exercise-targets" },
							{ direction: "outgoing", slug: "exercise-uses-equipment" },
						],
					},
				],
				["exercise-target", { relationships: [] }],
				["exercise-equipment", { relationships: [] }],
			]);
			expect(fitnessPlugin.signalSchemas.map(({ slug }) => slug)).toEqual(["workout.created"]);
			expect(fitnessPlugin.client).toMatchObject({
				homeView: null,
				routes: fitnessClientRoutes,
				analyticsSections: {
					fitness: {
						sortOrder: 20,
						icon: "dumbbell",
						exportName: "fitness-analytics",
						name: catalogMessage("analytics-section.fitness.name"),
					},
				},
				homeSections: {
					"next-workout": {
						sortOrder: 15,
						icon: "dumbbell",
						exportName: "fitness-home-next-workout",
						name: catalogMessage("home-section.next-workout.name"),
					},
				},
				assistantStarters: [
					catalogMessage("assistant-starter.summarize-workouts"),
					catalogMessage("assistant-starter.strongest-lift-progress"),
					catalogMessage("assistant-starter.log-bodyweight"),
				],
				entities: {
					"measurement-metric": { listPresentation: "entity-row", gridPresentation: "entity-card" },
					workout: {
						detailPage: "workout-detail",
						listPresentation: "workout-row",
						gridPresentation: "workout-card",
					},
					"workout-template": {
						listPresentation: "entity-row",
						gridPresentation: "entity-card",
						detailPage: "workout-template-detail",
					},
					exercise: {
						createRoute: "/exercises/new",
						detailPage: "exercise-detail",
						listPresentation: "entity-row",
						gridPresentation: "entity-card",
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
					"fitness-analytics": {
						kind: "analytics-section",
						automaticEntityPresentations: false,
						entry: "client/entries/analytics/section.tsx",
					},
					"fitness-home-next-workout": {
						kind: "home-section",
						automaticEntityPresentations: false,
						entry: "client/entries/home-sections/next-workout.tsx",
					},
					workouts: {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/workouts/screen.tsx",
					},
					"fitness-home": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/home/screen.tsx",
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
					"workout-editor": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/workout-editor/page.tsx",
					},
					"exercise-editor": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/exercise-editor/page.tsx",
					},
					"workout-template-detail": {
						kind: "page",
						settingsSchema: { fields: {} },
						automaticEntityPresentations: false,
						entry: "client/entries/workout-template/screen.tsx",
					},
				},
			});
			const exercise = fitnessPlugin.entitySchemas.find(({ slug }) => slug === "exercise");
			assert(exercise && "mergeIdentityProperties" in exercise);
			expect(exercise.mergeIdentityProperties).toEqual(["kind"]);
			expect(exercise.propertiesSchema.fields).not.toHaveProperty("muscles");
			expect(exercise.propertiesSchema.fields).not.toHaveProperty("equipment");
			const exerciseTarget = fitnessPlugin.entitySchemas.find(
				({ slug }) => slug === "exercise-target",
			);
			assert(exerciseTarget);
			assert("description" in exerciseTarget.propertiesSchema.fields);
			expect(exerciseTarget.propertiesSchema.fields).toMatchObject({
				description: { type: "string" },
				kind: {
					type: "enum",
					validation: { required: true },
					choices: {
						kind: "static",
						values: [
							{ value: "muscle" },
							{ value: "muscle_region" },
							{ value: "tendon" },
							{ value: "fascia" },
							{ value: "joint" },
							{ value: "region" },
						],
					},
				},
			});
			expect(exerciseTarget.propertiesSchema.fields["description"]).not.toHaveProperty(
				"validation",
			);
			const exerciseEquipment = fitnessPlugin.entitySchemas.find(
				({ slug }) => slug === "exercise-equipment",
			);
			assert(exerciseEquipment);
			assert("description" in exerciseEquipment.propertiesSchema.fields);
			expect(exerciseEquipment.propertiesSchema.fields).toMatchObject({
				description: { type: "string" },
			});
			expect(exerciseEquipment.propertiesSchema.fields["description"]).not.toHaveProperty(
				"validation",
			);
			const exerciseTargetsRelationship = fitnessPlugin.relationshipSchemas.find(
				({ slug }) => slug === "exercise-targets",
			);
			assert(exerciseTargetsRelationship);
			expect(exerciseTargetsRelationship).toMatchObject({
				sourceEntitySchemaSlug: "exercise",
				targetEntitySchemaSlug: "exercise-target",
				propertiesSchema: {
					fields: {
						role: {
							type: "enum",
							choices: {
								kind: "static",
								values: [{ value: "primary" }, { value: "secondary" }, { value: "stabilizer" }],
							},
						},
					},
				},
			});
			assert("role" in exerciseTargetsRelationship.propertiesSchema.fields);
			expect(exerciseTargetsRelationship.propertiesSchema.fields.role).not.toHaveProperty(
				"validation",
			);
			expect(exerciseTargetsRelationship.propertiesSchema.fields.role).not.toHaveProperty(
				"default",
			);
			const exerciseEquipmentRelationship = fitnessPlugin.relationshipSchemas.find(
				({ slug }) => slug === "exercise-uses-equipment",
			);
			assert(exerciseEquipmentRelationship);
			expect(exerciseEquipmentRelationship).toMatchObject({
				propertiesSchema: { fields: {} },
				sourceEntitySchemaSlug: "exercise",
				targetEntitySchemaSlug: "exercise-equipment",
			});
			expect(fitnessPlugin.configSchema).toMatchObject({ fields: {}, unknownKeys: "strict" });
			expect(
				fitnessPlugin.entitySchemas
					.filter((schema) => schema.slug !== "exercise")
					.every((schema) => !("mergeIdentityProperties" in schema)),
			).toBe(true);
			expect(fitnessPlugin.crons).toEqual([]);
			expect(fitnessPlugin.userBootstrap).toEqual([
				{
					slug: "initialize-workspace",
					description: "Initialize the user's fitness workspace",
					entities: [
						{ properties: {}, name: "Fitness Library", entitySchemaSlug: "fitness-library" },
					],
				},
			]);
			expect(declaredManifest.providers).toEqual([
				{
					rootEntitySchemaSlug: "exercise-equipment",
					slug: "exercise-equipment.fitness-catalog",
					information: { source: "fitness-catalog" },
					name: catalogMessage("provider.exercise-equipment-fitness-catalog.name"),
				},
				{
					rootEntitySchemaSlug: "exercise-target",
					slug: "exercise-target.fitness-catalog",
					information: { source: "fitness-catalog" },
					name: catalogMessage("provider.exercise-target-fitness-catalog.name"),
				},
				{
					rootEntitySchemaSlug: "exercise",
					slug: "exercise.free-exercise-db",
					information: { source: "free-exercise-db" },
					name: catalogMessage("provider.exercise-free-exercise-db.name"),
				},
			]);
			expect(declaredManifest.workflows).toEqual([
				{ slug: "import", scriptSlug: "import" },
				{ slug: "import-application", scriptSlug: "import-application" },
				{ slug: "import-merge", scriptSlug: "import-merge" },
			]);
			expect(declaredManifest.importSources.map(({ slug }) => slug)).toEqual(
				expectedImportSources.map(({ slug }) => slug),
			);
			for (const [index, source] of declaredManifest.importSources.entries()) {
				const expected = expectedImportSources[index];
				assert(expected);
				expect(source).toMatchObject({
					workflowSlug: "import",
					description: expected.description,
					exportHelp: { docsUrl: expected.docsUrl },
				});
				expect(source.inputSchema).toEqual<unknown>({
					unknownKeys: "strict",
					fields: {
						uploadToken: {
							position: 0,
							type: "string",
							hint: expected.hint,
							label: expected.label,
							description: anyOf(String),
							validation: { minLength: 1, required: true },
							format: { kind: "upload", allowedFileExtensions: ["csv"] },
						},
						timezone: {
							position: 1,
							type: "string",
							description: anyOf(String),
							format: { kind: "timezone" },
							validation: { required: true },
							label: catalogMessage("property.timezone"),
							hint: catalogMessage("property.timezone-hint"),
						},
					},
				});
				yield* Schema.decodeUnknownEffect(FitnessCreateImportRunBody)({
					source: source.slug,
					uploadToken: "upload-1",
					timezone: "Asia/Kolkata",
				});
			}
			expect(
				[hevyManifest, openScaleManifest, strongAppManifest, settingsManifest].map(
					({ kind, slug }) => ({ kind, slug }),
				),
			).toEqual([
				{ kind: "operation", slug: "import.hevy" },
				{ kind: "operation", slug: "import.open-scale" },
				{ kind: "operation", slug: "import.strong-app" },
				{ kind: "operation", slug: "import.settings" },
			]);
			expect(fitnessPlugin.savedViews.map(({ name, renderer }) => ({ name, renderer }))).toEqual([
				{
					renderer: { kind: "kernel", name: "entity-browser" },
					name: catalogMessage("saved-view.all-exercises.name"),
				},
				{
					name: catalogMessage("saved-view.all-workouts.name"),
					renderer: { kind: "plugin", exportName: "workouts" },
				},
				{
					name: catalogMessage("saved-view.all-measurements.name"),
					renderer: { kind: "plugin", exportName: "measurements" },
				},
				{
					renderer: { kind: "kernel", name: "entity-browser" },
					name: catalogMessage("saved-view.all-workout-templates.name"),
				},
			]);
		}),
	testTimeout,
);

it("binds the combined set policy and folds workout records on exercises", () => {
	const setPolicy = declaredManifest.hooks.find(({ slug }) => slug === "fitness.workout-set");
	const notificationHook = declaredManifest.hooks.find(
		({ slug }) => slug === "fitness.notification",
	);

	expect(setPolicy?.targets).toEqual(
		(["create", "update"] as const).map((operation) => ({
			operation,
			resource: "event",
			owner: { kind: "self" },
			entitySchemaSlug: "exercise",
			eventSchemaSlug: "workout-set",
		})),
	);
	expect(setPolicy).toMatchObject({
		position: 110,
		stage: "before",
		scriptSlug: "fitness.workout-set",
	});
	expect(declaredManifest.folds).toEqual([
		{
			scriptSlug: "fold.exercise-records",
			subject: { owner: { kind: "self" }, entitySchemaSlug: "exercise" },
			events: [{ owner: { kind: "self" }, eventSchemaSlug: "workout-set" }],
			entityProperties: [
				{ owner: { kind: "self" }, properties: ["startedAt"], entitySchemaSlug: "workout" },
			],
		},
	]);
	expect(notificationHook?.targets).toEqual([
		{
			operation: "emit",
			resource: "signal",
			owner: { kind: "self" },
			signalSchemaSlug: "workout.created",
		},
	]);
});

it("declares exercise library membership for creates and imports", () => {
	expect(fitnessPlugin.memberships).toEqual([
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
	]);
	expect(
		declaredManifest.hooks.filter(({ scriptSlug }) => scriptSlug.includes("library-membership")),
	).toEqual([]);
});
