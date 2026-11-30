import { expect } from "bun:test";

import type { AppPropertyDefinition } from "@ryot-app/contract/schema/property-schema";
import { fixtureManifest } from "@ryot-app/contract/testing";
import { assert } from "@ryot-app/testing/assert";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Cause, Effect, Exit, Option } from "effect";

import { PluginValidationError, validatePluginManifestReferences } from "./validation";

const score = { description: "Score", type: "number" as const, label: { key: "test.score" } };

const title = { description: "Title", type: "string" as const, label: { key: "test.title" } };

const state = { ...title, validation: { maxLength: 256 } };

const phase = {
	description: "Phase",
	type: "enum" as const,
	label: { key: "test.phase" },
	choices: { kind: "static" as const, values: [{ value: "early" }, { value: "late" }] },
};

const lastAt = { description: "Last", type: "datetime" as const, label: { key: "test.last" } };

const manifestWithFold = (input: {
	readonly eventSchemaSlugs?: readonly [string, ...string[]];
	readonly keys?: { readonly sort: string; readonly filter: string };
	readonly capabilities?: ReadonlyArray<"httpCall" | "executeRyotql">;
	readonly fields?: Record<string, AppPropertyDefinition<{ readonly key: string }>>;
	readonly entityProperties?: ReadonlyArray<{
		readonly entitySchemaSlug: string;
		readonly properties: readonly [string, ...string[]];
	}>;
}) => {
	const fixture = fixtureManifest();
	const [script] = fixture.scripts;
	const [entity, ...entities] = fixture.entitySchemas;
	assert(script);
	assert(entity);
	const { automationType: _automationType, inputProjection: _inputProjection, ...common } = script;
	const fold = {
		...common,
		slug: "fixture.fold",
		kind: "script" as const,
		capabilities: [...(input.capabilities ?? ["executeRyotql"])],
	};
	return {
		...fixture,
		scripts: [...fixture.scripts, fold],
		entitySchemas: [
			{
				...entity,
				fold: {
					scriptSlug: fold.slug,
					eventSchemaSlugs: input.eventSchemaSlugs ?? ["changed"],
					entityProperties: input.entityProperties ?? [
						{ properties: ["kind"], entitySchemaSlug: entity.slug },
					],
				},
			},
			...entities,
		],
		relationshipSchemas: [
			{
				slug: "link",
				name: { key: "test.link" },
				sourceEntitySchemaSlug: null,
				targetEntitySchemaSlug: null,
				propertiesSchema: {
					fields: {
						note: { description: "Note", type: "number" as const, label: { key: "test.note" } },
					},
				},
				projection: {
					...(input.keys ? { keys: input.keys } : {}),
					propertiesSchema: { unknownKeys: "strict" as const, fields: input.fields ?? { score } },
				},
			},
		],
	};
};

const issuesOf = (exit: Exit.Exit<unknown, unknown>) => {
	assert(Exit.isFailure(exit));
	const failure = Option.getOrThrow(Cause.findErrorOption(exit.cause));
	assert(failure instanceof PluginValidationError);
	return failure.issues;
};

it.effect(
	"validates entity folds and projection output schemas",
	() =>
		Effect.gen(function* () {
			yield* validatePluginManifestReferences(manifestWithFold({}));
			const issues = (input: Parameters<typeof manifestWithFold>[0]) =>
				Effect.map(
					Effect.exit(validatePluginManifestReferences(manifestWithFold(input))),
					issuesOf,
				);
			expect(yield* issues({ capabilities: ["httpCall"] })).toEqual([
				"Entity fold must use only read-only host capabilities and cannot call other scripts",
			]);
			expect(yield* issues({ eventSchemaSlugs: ["missing"] })).toEqual([
				"Entity fold input schema missing is not declared",
			]);
			expect(
				yield* issues({
					entityProperties: [{ properties: ["kind", "size"], entitySchemaSlug: "fixture-entity" }],
				}),
			).toEqual(["Entity fold reads fixture-entity property size, which is not declared"]);
			expect(
				yield* issues({
					entityProperties: [{ properties: ["kind"], entitySchemaSlug: "missing" }],
				}),
			).toEqual(["Entity fold reads missing property kind, which is not declared"]);
			expect(yield* issues({ fields: { note: score } })).toEqual([
				"Relationship projection requires a strict, non-empty output schema disjoint from source properties with at most 20 fields",
			]);
			const fields = {
				title,
				score,
				state,
				phase,
				lastAt,
				long: { ...title, validation: { maxLength: 257 } },
			};
			for (const filter of ["state", "phase"]) {
				yield* validatePluginManifestReferences(
					manifestWithFold({ fields, keys: { filter, sort: "lastAt" } }),
				);
			}
			for (const keys of [
				{ sort: "lastAt", filter: "title" },
				{ sort: "lastAt", filter: "long" },
				{ sort: "lastAt", filter: "score" },
				{ sort: "state", filter: "state" },
				{ sort: "score", filter: "state" },
				{ sort: "lastAt", filter: "missing" },
			]) {
				expect(yield* issues({ keys, fields })).toEqual([
					"Relationship projection keys of link must name a filter field that is a static enum or a string with a maxLength of at most 256, and a different datetime sort field",
				]);
			}
		}),
	testTimeout,
);
