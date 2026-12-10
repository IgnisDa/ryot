import { expect, test } from "bun:test";

import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { fixtureManifest } from "@ryot-io/contract/testing";
import { assert } from "@ryot-io/testing/assert";
import { it } from "@voila.dev/effect-bun-test";
import { Cause, Effect, Exit, Option } from "effect";

import {
	diffSchemaEvolution,
	SchemaEvolutionError,
	validateAdditiveSchemaEvolution,
} from "./schema-evolution";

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

it("rejects merge identity and relationship endpoint changes", () => {
	const previous = fixtureManifest();
	const entity = previous.entitySchemas[0];
	const relationship = previous.relationshipSchemas[0];
	assert(entity);
	assert(relationship);
	const exit = Effect.runSyncExit(
		validateAdditiveSchemaEvolution(previous, {
			...previous,
			entitySchemas: [{ ...entity, mergeIdentityProperties: ["name"] }],
			relationshipSchemas: [{ ...relationship, targetEntitySchemaSlug: null }],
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

const entityTarget = { type: "entity", slug: "fixture-entity" } as const;

const withEntityFields = (
	update: (
		fields: PluginManifest["entitySchemas"][number]["propertiesSchema"]["fields"],
	) => PluginManifest["entitySchemas"][number]["propertiesSchema"]["fields"],
) => {
	const previous = fixtureManifest();
	const entity = previous.entitySchemas[0];
	assert(entity);
	const next: PluginManifest = {
		...previous,
		entitySchemas: [entityWithFields(previous, update(entity.propertiesSchema.fields))],
	};
	return diffSchemaEvolution(previous, next);
};

test.each([
	{
		impacts: [{ kind: "type-removed", target: entityTarget }],
		name: "a removed entity schema deletes its items, and its events leave with them",
		next: (previous: PluginManifest): PluginManifest => ({ ...previous, entitySchemas: [] }),
	},
	{
		name: "a removed event schema deletes its events",
		impacts: [
			{
				kind: "type-removed",
				target: { type: "event", slug: "changed", entity: "fixture-entity" },
			},
		],
		next: (previous: PluginManifest): PluginManifest => {
			const entity = previous.entitySchemas[0];
			assert(entity);
			return { ...previous, entitySchemas: [{ ...entity, eventSchemas: [] }] };
		},
	},
	{
		name: "removed relationship and signal schemas delete their rows",
		next: (previous: PluginManifest): PluginManifest => ({
			...previous,
			signalSchemas: [],
			relationshipSchemas: [],
		}),
		impacts: [
			{ kind: "type-removed", target: { type: "relationship", slug: "fixture-link" } },
			{ kind: "type-removed", target: { type: "signal", slug: "fixture.signal" } },
		],
	},
	{
		impacts: [],
		name: "a changed signal property affects no stored rows",
		next: (previous: PluginManifest): PluginManifest => {
			const signal = previous.signalSchemas[0];
			assert(signal);
			return {
				...previous,
				signalSchemas: [
					{
						...signal,
						propertiesSchema: {
							fields: {
								value: { type: "string", description: "Value", label: { key: "test.value" } },
							},
						},
					},
				],
			};
		},
	},
])("$name", ({ next, impacts }) => {
	const previous = fixtureManifest();
	const evolution = diffSchemaEvolution(previous, next(previous));
	expect(evolution.refused).toEqual([]);
	expect(evolution.impacts).toEqual<unknown>(impacts);
});

it("strips a removed property", () => {
	const evolution = withEntityFields(({ name: _name, ...fields }) => fields);
	expect(evolution.refused).toEqual([]);
	expect(evolution.impacts).toEqual([
		{ property: "name", target: entityTarget, kind: "property-removed" },
	]);
});

it("removes values that a changed type, narrowed enum or new validation rejects", () => {
	const evolution = withEntityFields((fields) => {
		const { kind, name } = fields;
		assert(kind?.type === "enum");
		assert(name?.type === "string");
		return {
			name: { ...name, validation: { maxLength: 3 } },
			kind: { ...kind, choices: { kind: "static", values: [{ value: "one" }] } },
			added: { type: "number", description: "Added", label: { key: "test.added" } },
		};
	});
	expect(evolution.refused).toEqual([]);
	expect(evolution.impacts).toEqual([
		{ property: "name", target: entityTarget, kind: "values-removed" },
		{ property: "kind", target: entityTarget, kind: "values-removed" },
	]);
});

it("backfills a required property only when it declares a default", () => {
	const required = {
		type: "string",
		description: "Required value",
		validation: { required: true },
		label: { key: "test.required" },
	} as const;
	const backfilled = withEntityFields((fields) => ({
		...fields,
		name: { ...required, defaultValue: "unnamed" },
		required: { ...required, defaultValue: "none" },
	}));
	expect(backfilled.refused).toEqual([]);
	expect(backfilled.impacts).toEqual([
		{ property: "name", target: entityTarget, kind: "values-removed" },
		{ property: "name", target: entityTarget, kind: "default-backfilled" },
		{ property: "required", target: entityTarget, kind: "default-backfilled" },
	]);
	const refused = withEntityFields((fields) => ({ ...fields, required, name: required }));
	expect(refused.impacts).toEqual([]);
	expect(refused.refused).toEqual([
		{ code: "required_property_added", path: "entity:fixture-entity.name" },
		{ code: "required_property_added", path: "entity:fixture-entity.required" },
	]);
});

const withRequiredKind = (choices: ReadonlyArray<string>) => {
	const manifest = fixtureManifest();
	const fields = manifest.entitySchemas[0]?.propertiesSchema.fields;
	const kind = fields?.["kind"];
	assert(fields && kind?.type === "enum");
	return {
		...manifest,
		entitySchemas: [
			entityWithFields(manifest, {
				...fields,
				kind: {
					...kind,
					defaultValue: "one",
					validation: { required: true },
					choices: { kind: "static", values: choices.map((value) => ({ value })) },
				},
			}),
		],
	};
};

it("backfills the default where an already required property's values are removed", () => {
	const evolution = diffSchemaEvolution(
		withRequiredKind(["one", "two"]),
		withRequiredKind(["one"]),
	);
	expect(evolution.refused).toEqual([]);
	expect(evolution.impacts).toEqual([
		{ property: "kind", target: entityTarget, kind: "values-removed" },
		{ property: "kind", target: entityTarget, kind: "default-backfilled" },
	]);
});

const requiredKind = (choices: ReadonlyArray<string>) => {
	const fields = fixtureManifest().entitySchemas[0]?.propertiesSchema.fields;
	const kind = fields?.["kind"];
	assert(fields && kind?.type === "enum");
	return {
		...fields,
		kind: {
			...kind,
			validation: { required: true as const },
			choices: { kind: "static" as const, values: choices.map((value) => ({ value })) },
		},
	};
};
const requiredSchema = (choices: ReadonlyArray<string>) => {
	const manifest = fixtureManifest();
	return { ...manifest, entitySchemas: [entityWithFields(manifest, requiredKind(choices))] };
};

it("refuses changes that stored values cannot be checked or rewritten against", () => {
	const dynamic = withEntityFields((fields) => {
		const kind = fields["kind"];
		assert(kind?.type === "enum");
		return { ...fields, kind: { ...kind, choices: { kind: "dynamic", source: "kinds" } } };
	});
	expect(dynamic.impacts).toEqual([]);
	expect(dynamic.refused).toEqual([{ code: "enum_narrowed", path: "entity:fixture-entity.kind" }]);

	const narrowedRequired = diffSchemaEvolution(
		requiredSchema(["one", "two"]),
		requiredSchema(["one"]),
	);
	expect(narrowedRequired.impacts).toEqual([]);
	expect(narrowedRequired.refused).toEqual([
		{ code: "enum_narrowed", path: "entity:fixture-entity.kind" },
	]);

	const previous = fixtureManifest();
	const entity = previous.entitySchemas[0];
	const relationship = previous.relationshipSchemas[0];
	assert(entity);
	assert(relationship);
	const reshaped = diffSchemaEvolution(previous, {
		...previous,
		relationshipSchemas: [{ ...relationship, targetEntitySchemaSlug: null }],
		entitySchemas: [
			{ ...entity, propertiesSchema: { ...entity.propertiesSchema, unknownKeys: "strict" } },
		],
	});
	expect(reshaped.impacts).toEqual([]);
	expect(reshaped.refused).toEqual([
		{ code: "schema_changed", path: "relationship:fixture-link.endpoints" },
		{ code: "schema_changed", path: "entity:fixture-entity" },
	]);

	const nested = {
		type: "object",
		properties: {},
		description: "Nested",
		label: { key: "test.nested" },
	} as const;
	const withNested: PluginManifest = {
		...previous,
		entitySchemas: [entityWithFields(previous, { ...entity.propertiesSchema.fields, nested })],
	};
	const nestedRequired = diffSchemaEvolution(withNested, {
		...withNested,
		entitySchemas: [
			entityWithFields(withNested, {
				...entity.propertiesSchema.fields,
				nested: {
					...nested,
					properties: {
						inner: {
							type: "string",
							description: "Inner",
							defaultValue: "inner",
							label: { key: "test.inner" },
							validation: { required: true },
						},
					},
				},
			}),
		],
	});
	expect(nestedRequired.impacts).toEqual([]);
	expect(nestedRequired.refused).toEqual([
		{ code: "required_property_added", path: "entity:fixture-entity.nested.inner" },
	]);
});

it("summarizes every user settings change as dropped settings", () => {
	const settings = {
		fields: {
			density: { type: "string", description: "Density", label: { key: "test.density" } },
			theme: {
				type: "enum",
				description: "Theme",
				label: { key: "test.theme" },
				choices: { kind: "static", values: [{ value: "light" }, { value: "dark" }] },
			},
		},
	} as const;
	const previous: PluginManifest = { ...fixtureManifest(), userSettingsSchema: settings };
	const changed = diffSchemaEvolution(previous, {
		...previous,
		userSettingsSchema: {
			fields: {
				theme: {
					...settings.fields.theme,
					choices: { kind: "static", values: [{ value: "dark" }] },
				},
			},
		},
	});
	expect(changed.refused).toEqual([]);
	expect(changed.impacts).toEqual([{ kind: "settings-dropped" }]);
	const { userSettingsSchema: _removed, ...withoutSettings } = previous;
	expect(diffSchemaEvolution(previous, withoutSettings).impacts).toEqual([
		{ kind: "settings-dropped" },
	]);
	const required = { ...settings.fields.theme, validation: { required: true as const } };
	const requiredSettings: PluginManifest = {
		...previous,
		userSettingsSchema: { fields: { theme: required } },
	};
	const narrowedRequired = diffSchemaEvolution(requiredSettings, {
		...requiredSettings,
		userSettingsSchema: {
			fields: { theme: { ...required, choices: { kind: "static", values: [{ value: "dark" }] } } },
		},
	});
	expect(narrowedRequired.impacts).toEqual([]);
	expect(narrowedRequired.refused).toEqual([{ code: "enum_narrowed", path: "userSettings.theme" }]);
});
