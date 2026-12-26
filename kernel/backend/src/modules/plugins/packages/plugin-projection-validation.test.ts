import { expect } from "bun:test";

import type { PluginFoldRollup } from "@ryot-io/contract/modules/plugins/manifest/folds";
import type { AppPropertyDefinition } from "@ryot-io/contract/schema/property-schema";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Array, Cause, Effect, Exit, Option } from "effect";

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

const self = { kind: "self" } as const;

const lastAt = { description: "Last", type: "datetime" as const, label: { key: "test.last" } };

const manifestWithFold = (input: {
	readonly projected?: true;
	readonly subject?: string;
	readonly scriptSlug?: string;
	readonly rollups?: ReadonlyArray<PluginFoldRollup>;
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
		kind: "fold" as const,
		capabilities: [...(input.capabilities ?? ["executeRyotql"])],
	};
	return {
		...fixture,
		scripts: [...fixture.scripts, fold],
		entitySchemas: [
			{
				...entity,
				eventSchemas: entity.eventSchemas.map((event) =>
					input.projected
						? {
								...event,
								projection: {
									propertiesSchema: { fields: { score }, unknownKeys: "strict" as const },
								},
							}
						: event,
				),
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
		folds: [
			{
				scriptSlug: input.scriptSlug ?? fold.slug,
				subject: { owner: self, entitySchemaSlug: input.subject ?? entity.slug },
				events: Array.map(input.eventSchemaSlugs ?? (["changed"] as const), (eventSchemaSlug) => ({
					owner: self,
					eventSchemaSlug,
				})),
				entityProperties: (
					input.entityProperties ?? [{ properties: ["kind"], entitySchemaSlug: entity.slug }]
				).map(({ properties, entitySchemaSlug }) => ({
					properties,
					owner: self,
					entitySchemaSlug,
				})),
				...(input.rollups ? { rollups: input.rollups } : {}),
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

const manifestIssues = (manifest: Parameters<typeof validatePluginManifestReferences>[0]) =>
	Effect.map(Effect.exit(validatePluginManifestReferences(manifest)), issuesOf);

it.effect(
	"validates folds and projection output schemas",
	() =>
		Effect.gen(function* () {
			yield* validatePluginManifestReferences(manifestWithFold({}));
			const issues = (input: Parameters<typeof manifestWithFold>[0]) =>
				Effect.map(
					Effect.exit(validatePluginManifestReferences(manifestWithFold(input))),
					issuesOf,
				);
			expect(yield* issues({ scriptSlug: "fixture.automation" })).toEqual([
				"Fold fixture.automation must be a fold definition",
			]);
			expect(yield* issues({ subject: "missing" })).toEqual([
				"Fold fixture.fold subject missing is not declared",
			]);
			expect(yield* issues({ capabilities: ["httpCall"] })).toEqual([
				"Fold fixture.fold must use only read-only host capabilities and cannot call other scripts",
			]);
			expect(yield* issues({ eventSchemaSlugs: ["missing"] })).toEqual([
				"Fold fixture.fold input schema missing is not declared",
			]);
			expect(
				yield* issues({
					entityProperties: [{ properties: ["kind", "size"], entitySchemaSlug: "fixture-entity" }],
				}),
			).toEqual(["Fold fixture.fold reads fixture-entity property size, which is not declared"]);
			expect(
				yield* issues({
					entityProperties: [{ properties: ["kind"], entitySchemaSlug: "missing" }],
				}),
			).toEqual(["Fold fixture.fold reads missing property kind, which is not declared"]);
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

it.effect(
	"accepts fold rollups declared identically by every fold that declares them",
	() =>
		Effect.gen(function* () {
			const rollup: PluginFoldRollup = {
				slug: "activity",
				dimensions: [{ name: "kind", type: "string" }],
				measures: [{ name: "amount", type: "number" }],
			};
			const withTwoFolds = (second: PluginFoldRollup) => {
				const manifest = manifestWithFold({ projected: true, rollups: [rollup] });
				const [entity, ...entities] = manifest.entitySchemas;
				const [fold] = manifest.folds;
				assert(entity);
				assert(fold);
				return {
					...manifest,
					entitySchemas: [entity, { ...entity, slug: "fixture-other" }, ...entities],
					folds: [
						fold,
						{
							...fold,
							rollups: [second],
							entityProperties: [],
							subject: { owner: self, entitySchemaSlug: "fixture-other" },
						},
					],
				};
			};
			yield* validatePluginManifestReferences(withTwoFolds(rollup));
			const mismatch = [
				"Rollup activity must be declared identically, with the same script, by every fold that declares it",
			];
			expect(
				yield* manifestIssues(
					withTwoFolds({ ...rollup, measures: [{ type: "count", name: "amount" }] }),
				),
			).toEqual(mismatch);
			expect(
				yield* manifestIssues(
					withTwoFolds({ ...rollup, dimensions: [], measures: rollup.measures }),
				),
			).toEqual(mismatch);
		}),
	testTimeout,
);
