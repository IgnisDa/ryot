import { expect } from "bun:test";

import { parsePropertyValuesSafe } from "@ryot-io/contract/schema/property-values";
import { assert } from "@ryot-io/testing/assert";
import { it } from "@voila.dev/effect-bun-test";

import { declaredManifest } from "../tests/declared-manifest";
import { fitnessPlugin } from "./plugin";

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

it("routes workout creation, editing, template starts, and resumption to the same editor", () => {
	expect(declaredManifest.client?.routes).toMatchObject({
		"/workouts/new": "workout-editor",
		"/workout-editor": "workout-editor",
		"/workouts/$workoutId/edit": "workout-editor",
		"/templates/$templateId/start": "workout-editor",
	});
});

it("allows adding an exercise target without assuming a muscle role", () => {
	const relationship = fitnessPlugin.relationshipSchemas.find(
		({ slug }) => slug === "exercise-targets",
	);
	assert(relationship);
	expect(
		parsePropertyValuesSafe({ properties: {}, propertiesSchema: relationship.propertiesSchema }),
	).toEqual({ data: {}, success: true });
});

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
