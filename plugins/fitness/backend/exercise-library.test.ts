import { describe, expect, it } from "bun:test";

import { existingEntity } from "@ryot-io/plugin-backend-sdk/core";
import { defineSandboxTestHost, runSandboxTestScript } from "@ryot-io/plugin-backend-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { EntityId } from "@ryot-io/plugin-kit/schema";
import { inMemoryRyotql } from "@ryot-io/ryotql-recipes/test-utils";

import { exerciseEquipmentCatalog, exerciseTargetCatalog } from "../shared/taxonomy";
import { libraryLinkChanges } from "./exercise-library";
import libraryLinks from "./providers/exercise/free-exercise-db/library-links.sandbox";
import { exerciseLinks } from "./providers/exercise/free-exercise-db/shared";

const entries = (entitySchemaSlug: string, externalIds: readonly string[]) =>
	externalIds.map((externalId) => ({
		externalId,
		entitySchemaSlug,
		ownership: "global",
		entitySchemaPluginId: "fitness-owner",
		id: `${entitySchemaSlug}:${externalId}`,
	}));

describe("exercise library links", () => {
	it("replaces only the links of library exercises, clearing ones the library no longer has", () => {
		const press = EntityId.make("press");
		const chest = EntityId.make("chest");
		const groups = exerciseLinks(
			[
				{
					searchText: "",
					name: "Bench Press",
					externalId: "press",
					equipment: "unknown",
					primaryMuscles: ["chest"],
					secondaryMuscles: ["neck"],
					properties: {
						images: [],
						force: null,
						mechanic: null,
						instructions: [],
						level: "beginner",
						kind: "reps_and_weight",
					},
				},
			],
			{
				equipment: new Map(),
				targets: new Map([["chest", chest]]),
				exercises: new Map([["press", press]]),
			},
		);
		const selector = {
			type: "anchored",
			direction: "outgoing",
			anchor: existingEntity(press),
		} as const;

		expect(libraryLinkChanges(groups).globalRelationships).toEqual([
			{
				selector,
				relationshipSchemaSlug: "exercise-targets",
				relationships: [
					{
						source: selector.anchor,
						target: existingEntity(chest),
						properties: { role: "primary" },
					},
				],
			},
			{ selector, relationships: [], relationshipSchemaSlug: "exercise-uses-equipment" },
		]);
	});

	it("reads only the entries that a page of exercises links", () => {
		const names = Array.from({ length: 26 }, (_, index) => `Exercise ${index + 10}`);
		const read: unknown[] = [];
		const execute = inMemoryRyotql({
			pluginId: "fitness-owner",
			tables: {
				entity: [
					...entries("exercise", names),
					...entries(
						"exercise-target",
						exerciseTargetCatalog.map(({ externalId }) => externalId),
					),
					...entries(
						"exercise-equipment",
						exerciseEquipmentCatalog.map(({ externalId }) => externalId),
					),
				],
			},
		});
		const host = defineSandboxTestHost(libraryLinks.manifest, {
			getCachedValue: () => Effect.succeed(null),
			setCachedValue: () => Effect.succeed(null),
			executeRyotql: (request) =>
				execute(request).pipe(
					Effect.tap(({ data }) =>
						Effect.sync(() =>
							read.push(...Object.values(data).flatMap(({ items }) => items.map(({ id }) => id))),
						),
					),
				),
			httpCall: () =>
				Effect.succeed({
					status: 200,
					headers: {},
					body: JSON.stringify(
						names.map((name) => ({
							name,
							level: "beginner",
							category: "strength",
							primaryMuscles: ["chest"],
						})),
					),
				}),
		});
		return Effect.runPromise(
			Effect.gen(function* () {
				const result = yield* runSandboxTestScript(libraryLinks, { page: 2 }, host, {
					metadata: {},
					sandboxScriptId: "script-test",
					startedAt: "2026-08-06T00:00:00.000Z",
				});
				expect(read).toEqual(["exercise:Exercise 35", "exercise-target:chest"]);
				expect(result.output).toEqual({ nextPage: null });
				expect(
					result.changes?.globalRelationships?.map(({ relationships }) =>
						relationships.map(({ target }) => target),
					),
				).toEqual([[existingEntity(EntityId.make("exercise-target:chest"))], []]);
			}),
		);
	});
});
