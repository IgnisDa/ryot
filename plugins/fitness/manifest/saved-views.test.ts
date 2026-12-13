import { describe, expect, it } from "bun:test";

import { objectContaining } from "@ryot-io/testing/matchers";

import { fitnessPlugin } from "./plugin";
import { fitnessSavedViews } from "./saved-views";

const savedView = (slug: string) =>
	fitnessSavedViews().find((candidate) => candidate.slug === slug);

describe("fitness saved-view presentations", () => {
	it("projects one exercise image locator instead of the image array", () => {
		const image = fitnessPlugin.client.entities.exercise.presentation.entity.find(
			(selection) => selection.key === "presentationImage",
		);
		expect(image).toEqual<unknown>(
			objectContaining({ expr: objectContaining({ type: "jsonPath", path: ["images", 0] }) }),
		);
	});

	it.each([
		["all-workouts", "saved-view.all-workouts.name", "workouts", 1],
		["all-measurements", "saved-view.all-measurements.name", "measurements", 2],
	] as const)(
		"renders %s with its plugin page and no data sources",
		(slug, nameKey, exportName, sortOrder) => {
			expect(fitnessSavedViews().find((view) => view.slug === slug)).toMatchObject({
				sortOrder,
				settings: {},
				dataSources: null,
				name: { key: nameKey },
				renderer: { exportName, kind: "plugin" },
			});
		},
	);

	it("names each tracker with its view name and keeps templates as an alternate page", () => {
		expect(
			Object.entries(fitnessPlugin.client.trackers).map(([slug, tracker]) => ({
				slug,
				name: "name" in tracker ? tracker.name : undefined,
			})),
		).toEqual(
			["all-workout-templates", "all-exercises", "all-workouts", "all-measurements"].map(
				(slug) => ({
					slug,
					name:
						slug === "all-workout-templates"
							? undefined
							: fitnessSavedViews().find((view) => view.slug === slug)?.name,
				}),
			),
		);
		expect(fitnessPlugin.client.trackers).toEqual<unknown>(
			objectContaining({
				"all-exercises": objectContaining({ providerSearch: true }),
				"all-workouts": objectContaining({ capturePath: "/workouts/new" }),
			}),
		);
		expect("capturePath" in fitnessPlugin.client.trackers["all-measurements"]).toBe(false);
	});

	it("orders exercises by times performed and templates by creation", () => {
		const exercise = savedView("all-exercises");
		const templates = savedView("all-workout-templates");
		expect(JSON.stringify(exercise?.dataSources)).toContain('"function":"countDistinct"');
		expect(JSON.stringify(templates?.dataSources)).toContain('"field":"createdAt"');
		expect(exercise?.settings).not.toHaveProperty("filterFields");
	});
});
