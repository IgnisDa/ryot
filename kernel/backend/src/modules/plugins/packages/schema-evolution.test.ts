import { expect, test } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { it } from "@voila.dev/effect-bun-test";
import { Cause, Effect, Exit, Option } from "effect";

import { SchemaEvolutionError, validateAdditiveSchemaEvolution } from "./schema-evolution";

const entityWithFields = (
	manifest: PluginManifest,
	fields: PluginManifest["entitySchemas"][number]["propertiesSchema"]["fields"],
) => {
	const entity = manifest.entitySchemas[0];
	assert(entity);
	return { ...entity, propertiesSchema: { ...entity.propertiesSchema, fields } };
};

const evolve = (next: (previous: PluginManifest) => PluginManifest) => {
	const previous = fixtureManifest();
	return Effect.runSyncExit(validateAdditiveSchemaEvolution(previous, next(previous)));
};

it("accepts new schemas, optional properties, and widened enums", () => {
	const exit = evolve((previous) => {
		const entity = previous.entitySchemas[0];
		assert(entity);
		const kind = entity.propertiesSchema.fields["kind"];
		assert(kind?.type === "enum");
		assert(kind.choices.kind === "static");
		return {
			...previous,
			signalSchemas: [
				...previous.signalSchemas,
				{
					slug: "fixture.added",
					catalogState: "active",
					name: { key: "test.added" },
					propertiesSchema: { fields: {} },
					audiencePolicy: { kind: "actor" },
					notificationHookSlug: "fixture.created",
				},
			],
			entitySchemas: [
				entityWithFields(previous, {
					...entity.propertiesSchema.fields,
					optional: {
						type: "string",
						description: "Optional value",
						label: { key: "test.optional" },
					},
					kind: {
						...kind,
						choices: { kind: "static", values: [...kind.choices.values, { value: "three" }] },
					},
				}),
			],
		};
	});
	expect(Exit.isSuccess(exit)).toBe(true);
});

it("accepts relabelled and redescribed properties, including nested ones", () => {
	const exit = evolve((previous) => {
		const entity = previous.entitySchemas[0];
		assert(entity);
		const fields = Object.fromEntries(
			Object.entries(entity.propertiesSchema.fields).map(([key, field]) => [
				key,
				{ ...field, description: "Clearer wording", label: { key: "test.renamed" } },
			]),
		);
		return { ...previous, entitySchemas: [entityWithFields(previous, fields)] };
	});
	expect(Exit.isSuccess(exit)).toBe(true);
});

it("rejects a changed dynamic choice source", () => {
	const initial = fixtureManifest();
	const initialEntity = initial.entitySchemas[0];
	assert(initialEntity);
	const initialKind = initialEntity.propertiesSchema.fields["kind"];
	const previous: PluginManifest = {
		...initial,
		entitySchemas: [
			entityWithFields(initial, {
				...initialEntity.propertiesSchema.fields,
				kind: { ...initialKind, choices: { kind: "dynamic", source: "statuses-v1" } },
			}),
		],
	};
	const nextEntity = previous.entitySchemas[0];
	assert(nextEntity);
	const nextKind = nextEntity.propertiesSchema.fields["kind"];
	assert(nextKind?.type === "enum");
	const next: PluginManifest = {
		...previous,
		entitySchemas: [
			entityWithFields(previous, {
				...nextEntity.propertiesSchema.fields,
				kind: { ...nextKind, choices: { kind: "dynamic", source: "statuses-v2" } },
			}),
		],
	};

	const exit = Effect.runSyncExit(validateAdditiveSchemaEvolution(previous, next));
	expect(Exit.isFailure(exit)).toBe(true);
	if (Exit.isFailure(exit)) {
		const error = Option.getOrThrow(Cause.findErrorOption(exit.cause));
		assert(error instanceof SchemaEvolutionError);
		expect(error.issues).toContainEqual({
			code: "enum_narrowed",
			path: "entity:fixture-entity.kind",
		});
	}
});

it("accepts metadata renames and same-version compatible content", () => {
	expect(
		Exit.isSuccess(
			evolve((previous) => ({
				...previous,
				metadata: { ...previous.metadata, name: { key: "test.renamed" } },
			})),
		),
	).toBe(true);
});

it("rejects event reparenting without changing its local event name", () => {
	const previous = fixtureManifest();
	const entity = previous.entitySchemas[0];
	assert(entity);
	const next = {
		...previous,
		entitySchemas: [
			{ ...entity, eventSchemas: [] },
			{ ...entity, slug: "other-entity" },
		],
	};
	const exit = Effect.runSyncExit(validateAdditiveSchemaEvolution(previous, next));
	assert(Exit.isFailure(exit));
	const error = Option.getOrThrow(Cause.findErrorOption(exit.cause));
	expect(error.issues.some(({ code }) => code === "schema_removed")).toBe(true);
});

it("accepts adding, changing, and removing entity editors", () => {
	const initial = fixtureManifest();
	const entity = initial.entitySchemas[0];
	assert(entity);
	const withEditor = (slugs: readonly string[]) => ({
		...initial,
		entitySchemas: [
			{
				...entity,
				editor: { relationships: slugs.map((slug) => ({ slug, direction: "outgoing" as const })) },
			},
		],
	});
	for (const [previous, next] of [
		[initial, withEditor([])],
		[withEditor([]), withEditor(["fixture-link"])],
		[withEditor(["fixture-link"]), initial],
	] as const) {
		expect(
			Exit.isSuccess(Effect.runSyncExit(validateAdditiveSchemaEvolution(previous, next))),
		).toBe(true);
	}
});

it("rejects changes to entity and relationship identity", () => {
	const previous = fixtureManifest();
	const entity = previous.entitySchemas[0];
	const relationship = previous.relationshipSchemas[0];
	assert(entity);
	assert(relationship);
	const exit = Effect.runSyncExit(
		validateAdditiveSchemaEvolution(previous, {
			...previous,
			entitySchemas: [{ ...entity, mergeIdentityProperties: ["name"] }],
			relationshipSchemas: [{ ...relationship, keyed: true, targetEntitySchemaSlug: null }],
		}),
	);
	assert(Exit.isFailure(exit));
	const error = Option.getOrThrow(Cause.findErrorOption(exit.cause));
	expect(error.issues).toContainEqual({
		code: "schema_changed",
		path: `entity:${entity.slug}.mergeIdentityProperties`,
	});
	expect(error.issues).toContainEqual({
		code: "schema_changed",
		path: `relationship:${relationship.slug}.endpoints`,
	});
	expect(error.issues).toContainEqual({
		code: "schema_changed",
		path: `relationship:${relationship.slug}.keyed`,
	});
});

test.each([
	{
		code: "schema_removed",
		next: (previous: PluginManifest): PluginManifest => ({ ...previous, signalSchemas: [] }),
	},
	{
		code: "property_removed",
		next: (previous: PluginManifest): PluginManifest => {
			const entity = previous.entitySchemas[0];
			assert(entity);
			const { name: _name, ...fields } = entity.propertiesSchema.fields;
			return { ...previous, entitySchemas: [entityWithFields(previous, fields)] };
		},
	},
	{
		code: "property_type_changed",
		next: (previous: PluginManifest): PluginManifest => {
			const entity = previous.entitySchemas[0];
			assert(entity);
			return {
				...previous,
				entitySchemas: [
					entityWithFields(previous, {
						...entity.propertiesSchema.fields,
						name: { type: "number", label: { key: "test.name" }, description: "Fixture name" },
					}),
				],
			};
		},
	},
	{
		code: "required_property_added",
		next: (previous: PluginManifest): PluginManifest => {
			const entity = previous.entitySchemas[0];
			assert(entity);
			return {
				...previous,
				entitySchemas: [
					entityWithFields(previous, {
						...entity.propertiesSchema.fields,
						required: {
							type: "string",
							description: "Required value",
							validation: { required: true },
							label: { key: "test.required" },
						},
					}),
				],
			};
		},
	},
	{
		code: "enum_narrowed",
		next: (previous: PluginManifest): PluginManifest => {
			const entity = previous.entitySchemas[0];
			assert(entity);
			const kind = entity.propertiesSchema.fields["kind"];
			assert(kind?.type === "enum");
			assert(kind.choices.kind === "static");
			return {
				...previous,
				entitySchemas: [
					entityWithFields(previous, {
						...entity.propertiesSchema.fields,
						kind: { ...kind, choices: { kind: "static", values: kind.choices.values.slice(0, 1) } },
					}),
				],
			};
		},
	},
	{
		code: "enum_narrowed",
		next: (previous: PluginManifest): PluginManifest => {
			const entity = previous.entitySchemas[0];
			assert(entity);
			const kind = entity.propertiesSchema.fields["kind"];
			assert(kind?.type === "enum");
			return {
				...previous,
				entitySchemas: [
					entityWithFields(previous, {
						...entity.propertiesSchema.fields,
						kind: { ...kind, choices: { kind: "dynamic", source: "other-source" } },
					}),
				],
			};
		},
	},
])("rejects $code with a structured issue", ({ code, next }) => {
	const exit = evolve(next);
	expect(Exit.isFailure(exit)).toBe(true);
	if (Exit.isFailure(exit)) {
		const error = Option.getOrThrow(Cause.findErrorOption(exit.cause));
		assert(error instanceof SchemaEvolutionError);
		expect(error.issues.some((issue) => issue.code === code)).toBe(true);
	}
});

it("rejects required fields with defaults on existing schemas", () => {
	const exit = evolve((previous) => {
		const entity = previous.entitySchemas[0];
		assert(entity);
		return {
			...previous,
			entitySchemas: [
				entityWithFields(previous, {
					...entity.propertiesSchema.fields,
					status: {
						type: "string",
						defaultValue: "new",
						description: "Status",
						label: { key: "test.status" },
						validation: { required: true },
					},
				}),
			],
		};
	});
	assertExitFails(
		exit,
		new SchemaEvolutionError({
			issues: [{ code: "required_property_added", path: "entity:fixture-entity.status" }],
		}),
	);
});

it("rejects new constraints on existing event groups and events", () => {
	const manifest = fixtureManifest();
	const [entity] = manifest.entitySchemas;
	const [event] = entity?.eventSchemas ?? [];
	assert(entity && event);
	const anchor = { ...event, slug: "anchor" };
	const dependent = { ...event, slug: "dependent" };
	const group: PluginManifest["entitySchemas"][number]["eventSchemas"][number]["eventGroup"] = {
		immutableProperties: [],
		keyProperties: ["order"],
		dependents: [{ matchProperties: ["order"], eventSchemaSlug: "dependent" }],
	};
	const eventManifest = (
		eventSchemas: PluginManifest["entitySchemas"][number]["eventSchemas"],
	) => ({ ...manifest, entitySchemas: [{ ...entity, eventSchemas }] });
	assertExitFails(
		Effect.runSyncExit(
			validateAdditiveSchemaEvolution(
				eventManifest([anchor, dependent]),
				eventManifest([{ ...anchor, eventGroup: group }, dependent]),
			),
		),
		new SchemaEvolutionError({
			issues: [{ code: "schema_changed", path: `event:${entity.slug}:anchor.eventGroup` }],
		}),
	);
	assertExitFails(
		Effect.runSyncExit(
			validateAdditiveSchemaEvolution(
				eventManifest([{ ...anchor, eventGroup: group }, dependent]),
				eventManifest([
					{ ...anchor, eventGroup: { ...group, positionProperty: "position" } },
					dependent,
				]),
			),
		),
		new SchemaEvolutionError({
			issues: [{ code: "schema_changed", path: `event:${entity.slug}:anchor.eventGroup` }],
		}),
	);
	assertExitFails(
		Effect.runSyncExit(
			validateAdditiveSchemaEvolution(
				eventManifest([dependent]),
				eventManifest([{ ...anchor, eventGroup: group }, dependent]),
			),
		),
		new SchemaEvolutionError({
			issues: [{ code: "schema_changed", path: `event:${entity.slug}:anchor.eventGroup` }],
		}),
	);
	expect(
		Effect.runSyncExit(
			validateAdditiveSchemaEvolution(
				eventManifest([]),
				eventManifest([{ ...anchor, eventGroup: group }, dependent]),
			),
		),
	).toEqual(Exit.void);
});

it("rejects new required fields in existing nested objects", () => {
	const previous = fixtureManifest();
	const [entity] = previous.entitySchemas;
	assert(entity);
	const nested = {
		type: "object",
		properties: {},
		description: "Details",
		label: { key: "test.details" },
	} as const;
	const prior = {
		...previous,
		entitySchemas: [
			entityWithFields(previous, { ...entity.propertiesSchema.fields, details: nested }),
		],
	};
	const next = {
		...prior,
		entitySchemas: [
			entityWithFields(prior, {
				...entity.propertiesSchema.fields,
				details: {
					...nested,
					properties: {
						title: {
							type: "string",
							description: "Title",
							defaultValue: "untitled",
							label: { key: "test.title" },
							validation: { required: true },
						},
					},
				},
			}),
		],
	};
	assertExitFails(
		Effect.runSyncExit(validateAdditiveSchemaEvolution(prior, next)),
		new SchemaEvolutionError({
			issues: [{ code: "required_property_added", path: "entity:fixture-entity.details.title" }],
		}),
	);
});
