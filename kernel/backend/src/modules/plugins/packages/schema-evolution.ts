import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type {
	AppPropertyDefinition,
	PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { isAppPropertyRequired } from "@ryot-io/contract/schema/property-schema";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { Effect, Schema } from "effect";

const SchemaEvolutionIssue = Schema.Struct({
	path: Schema.String,
	code: Schema.Literals([
		"enum_narrowed",
		"schema_changed",
		"schema_removed",
		"property_changed",
		"property_removed",
		"property_type_changed",
		"required_property_added",
	]),
});

export type SignalImpactTarget = { readonly slug: string; readonly type: "signal" };

export type SchemaImpactTarget =
	| { readonly slug: string; readonly type: "entity" }
	| { readonly slug: string; readonly type: "relationship" }
	| { readonly slug: string; readonly type: "event"; readonly entity: string };

/**
 * Rows of other types that deleting a removed entity or event type's rows deletes or rewrites:
 * events whose session item it deletes, links and collection memberships of its items, and events
 * whose references to deleted events are cleared.
 */
export type CascadeDataImpact = {
	readonly target: Exclude<SchemaImpactTarget, { readonly type: "relationship" }>;
	readonly kind:
		| "links-removed"
		| "references-cleared"
		| "linked-events-removed"
		| "collection-memberships-removed";
};

/** What activating a breaking schema change does to stored rows, before they are counted. */
export type SchemaDataImpact =
	| { readonly kind: "settings-dropped" }
	| { readonly kind: "type-removed"; readonly target: SchemaImpactTarget | SignalImpactTarget }
	| {
			readonly property: string;
			readonly target: SchemaImpactTarget;
			readonly kind: "values-removed" | "property-removed" | "default-backfilled";
	  };

type SchemaEvolutionIssue = typeof SchemaEvolutionIssue.Type;

type PropertySchemaDefinition = {
	readonly slug: string;
	readonly propertiesSchema: PropertySchema<unknown>;
};

export class SchemaEvolutionError extends Schema.TaggedError<
	SchemaEvolutionError,
	{ readonly brand: unique symbol }
>()("SchemaEvolutionError", { issues: Schema.Array(SchemaEvolutionIssue) }) {}

const structuralProperty = (property: AppPropertyDefinition<unknown>) => {
	if (property.type === "enum" || property.type === "enum-array") {
		const { choices: _choices, ...rest } = property;
		return rest;
	}
	if (property.type === "object") {
		const { properties: _properties, ...rest } = property;
		return rest;
	}
	if (property.type === "array") {
		const { items: _items, ...rest } = property;
		return rest;
	}
	return property;
};

const comparableProperty = (property: AppPropertyDefinition<unknown>) => {
	const { label: _label, description: _description, ...behavior } = structuralProperty(property);
	return behavior;
};

/** The stored rows one schema holds; signals and user settings have none of their own. */
type ImpactScope = null | "settings" | SchemaImpactTarget;

type Evolution = {
	readonly impacts: Array<SchemaDataImpact>;
	readonly issues: Array<SchemaEvolutionIssue>;
	readonly refused: Array<SchemaEvolutionIssue>;
};

const allow = (evolution: Evolution, issue: SchemaEvolutionIssue) => {
	evolution.issues.push(issue);
};

const refuse = (evolution: Evolution, issue: SchemaEvolutionIssue) => {
	evolution.issues.push(issue);
	evolution.refused.push(issue);
};

const hasDynamicChoices = (property: AppPropertyDefinition<unknown>): boolean => {
	if (property.type === "enum" || property.type === "enum-array") {
		return property.choices.kind === "dynamic";
	}
	if (property.type === "object") {
		return Object.values(property.properties).some(hasDynamicChoices);
	}
	return property.type === "array" && hasDynamicChoices(property.items);
};

const compareProperty = (
	path: string,
	previous: AppPropertyDefinition<unknown>,
	next: AppPropertyDefinition<unknown>,
	evolution: Evolution,
) => {
	if (previous.type !== next.type) {
		allow(evolution, { path, code: "property_type_changed" });
		return;
	}
	if (
		(previous.type === "enum" || previous.type === "enum-array") &&
		(next.type === "enum" || next.type === "enum-array")
	) {
		const previousChoices = previous.choices;
		const nextChoices = next.choices;
		if (
			(previousChoices.kind === "dynamic" &&
				(nextChoices.kind !== "dynamic" || previousChoices.source !== nextChoices.source)) ||
			(previousChoices.kind === "static" && nextChoices.kind === "dynamic") ||
			(previousChoices.kind === "static" &&
				nextChoices.kind === "static" &&
				previousChoices.values.some(
					(choice) => !nextChoices.values.some((nextChoice) => nextChoice.value === choice.value),
				))
		) {
			allow(evolution, { path, code: "enum_narrowed" });
		}
	}
	if (previous.type === "object" && next.type === "object") {
		for (const [key, previousProperty] of Object.entries(previous.properties)) {
			const nextProperty = next.properties[key];
			if (nextProperty) {
				compareProperty(`${path}.${key}`, previousProperty, nextProperty, evolution);
			} else {
				allow(evolution, { path: `${path}.${key}`, code: "property_removed" });
			}
		}
		for (const [key, nextProperty] of Object.entries(next.properties)) {
			if (!previous.properties[key] && isAppPropertyRequired(nextProperty)) {
				refuse(evolution, { path: `${path}.${key}`, code: "required_property_added" });
			}
		}
	}
	if (previous.type === "array" && next.type === "array") {
		compareProperty(`${path}[]`, previous.items, next.items, evolution);
	}
	if (!jsonValueEquals(comparableProperty(previous), comparableProperty(next))) {
		allow(evolution, { path, code: "property_changed" });
	}
};

const addImpact = (
	evolution: Evolution,
	scope: ImpactScope,
	kind: "values-removed" | "property-removed" | "default-backfilled",
	property: string,
) => {
	if (scope === "settings") {
		if (!evolution.impacts.some((impact) => impact.kind === "settings-dropped")) {
			evolution.impacts.push({ kind: "settings-dropped" });
		}
		return;
	}
	if (scope !== null) {
		evolution.impacts.push({ kind, property, target: scope });
	}
};

const compareFields = (
	path: string,
	previous: PropertySchema<unknown>["fields"],
	next: PropertySchema<unknown>["fields"],
	scope: ImpactScope,
	evolution: Evolution,
) => {
	for (const [key, previousProperty] of Object.entries(previous)) {
		const propertyPath = `${path}.${key}`;
		const nextProperty = next[key];
		if (!nextProperty) {
			allow(evolution, { path: propertyPath, code: "property_removed" });
			addImpact(evolution, scope, "property-removed", key);
			continue;
		}
		const issues = evolution.issues.length;
		const refused = evolution.refused.length;
		compareProperty(propertyPath, previousProperty, nextProperty, evolution);
		const required =
			isAppPropertyRequired(nextProperty) && !isAppPropertyRequired(previousProperty);
		if (required && nextProperty.defaultValue === undefined) {
			refuse(evolution, { path: propertyPath, code: "required_property_added" });
		}
		if (evolution.refused.length > refused || evolution.issues.length === issues) {
			continue;
		}
		// Stored values can be checked only against static choices, and removing a required value
		// with no default to backfill would leave its row failing validation on its next write.
		if (
			scope !== null &&
			(hasDynamicChoices(nextProperty) ||
				(isAppPropertyRequired(nextProperty) && nextProperty.defaultValue === undefined))
		) {
			evolution.refused.push(...evolution.issues.slice(issues));
			continue;
		}
		addImpact(evolution, scope, "values-removed", key);
		if (isAppPropertyRequired(nextProperty) && scope !== "settings") {
			addImpact(evolution, scope, "default-backfilled", key);
		}
	}
	for (const [key, nextProperty] of Object.entries(next)) {
		if (previous[key] || !isAppPropertyRequired(nextProperty)) {
			continue;
		}
		const issue = { path: `${path}.${key}`, code: "required_property_added" } as const;
		if (nextProperty.defaultValue === undefined) {
			refuse(evolution, issue);
			continue;
		}
		allow(evolution, issue);
		if (scope !== "settings") {
			addImpact(evolution, scope, "default-backfilled", key);
		}
	}
};

const comparePropertySchema = (
	path: string,
	previous: PropertySchema<unknown>,
	next: PropertySchema<unknown>,
	scope: ImpactScope,
	evolution: Evolution,
) => {
	compareFields(path, previous.fields, next.fields, scope, evolution);
	if (
		!jsonValueEquals(
			{ rules: previous.rules, unknownKeys: previous.unknownKeys },
			{ rules: next.rules, unknownKeys: next.unknownKeys },
		)
	) {
		refuse(evolution, { path, code: "schema_changed" });
	}
};

const compareDefinitions = <Definition extends PropertySchemaDefinition>(
	kind: string,
	previous: ReadonlyArray<Definition>,
	next: ReadonlyArray<Definition>,
	evolution: Evolution,
	target: (definition: Definition) => null | SchemaImpactTarget | SignalImpactTarget,
) => {
	const nextBySlug = new Map(next.map((definition) => [definition.slug, definition]));
	for (const previousDefinition of previous) {
		const path = `${kind}:${previousDefinition.slug}`;
		const nextDefinition = nextBySlug.get(previousDefinition.slug);
		const scope = target(previousDefinition);
		if (!nextDefinition) {
			allow(evolution, { path, code: "schema_removed" });
			if (scope !== null) {
				evolution.impacts.push({ target: scope, kind: "type-removed" });
			}
			continue;
		}
		comparePropertySchema(
			path,
			previousDefinition.propertiesSchema,
			nextDefinition.propertiesSchema,
			scope?.type === "signal" ? null : scope,
			evolution,
		);
	}
};

/**
 * Classifies how `next` changes the schemas of `previous`. `issues` lists every non-additive
 * change; `refused` are those no activation can apply, and `impacts` what applying the others does to
 * stored rows. Events of a removed entity schema leave with its items, so they add no impact.
 */
export const diffSchemaEvolution = (previous: PluginManifest, next: PluginManifest) => {
	const evolution: Evolution = { issues: [], impacts: [], refused: [] };
	if (previous.metadata.packageId !== next.metadata.packageId) {
		refuse(evolution, { code: "schema_changed", path: "metadata.packageId" });
	}
	for (const entity of previous.entitySchemas) {
		const candidate = next.entitySchemas.find(({ slug }) => slug === entity.slug);
		if (
			candidate &&
			!jsonValueEquals(
				entity.mergeIdentityProperties ?? [],
				candidate.mergeIdentityProperties ?? [],
			)
		) {
			refuse(evolution, {
				code: "schema_changed",
				path: `entity:${entity.slug}.mergeIdentityProperties`,
			});
		}
	}
	for (const relationship of previous.relationshipSchemas) {
		const candidate = next.relationshipSchemas.find(({ slug }) => slug === relationship.slug);
		if (
			candidate &&
			(relationship.sourceEntitySchemaSlug !== candidate.sourceEntitySchemaSlug ||
				relationship.targetEntitySchemaSlug !== candidate.targetEntitySchemaSlug)
		) {
			refuse(evolution, {
				code: "schema_changed",
				path: `relationship:${relationship.slug}.endpoints`,
			});
		}
	}
	for (const provider of previous.providers) {
		const candidate = next.providers.find(({ slug }) => slug === provider.slug);
		if (candidate && provider.rootEntitySchemaSlug !== candidate.rootEntitySchemaSlug) {
			refuse(evolution, {
				code: "schema_changed",
				path: `provider:${provider.slug}.rootEntitySchemaSlug`,
			});
		}
	}
	if (previous.userSettingsSchema) {
		if (!next.userSettingsSchema) {
			allow(evolution, { path: "userSettings", code: "schema_removed" });
			evolution.impacts.push({ kind: "settings-dropped" });
		} else {
			comparePropertySchema(
				"userSettings",
				previous.userSettingsSchema,
				next.userSettingsSchema,
				"settings",
				evolution,
			);
		}
	}
	compareDefinitions(
		"entity",
		previous.entitySchemas,
		next.entitySchemas,
		evolution,
		({ slug }) => ({ slug, type: "entity" }),
	);
	for (const entity of previous.entitySchemas) {
		const candidate = next.entitySchemas.find(({ slug }) => slug === entity.slug);
		compareDefinitions(
			`event:${entity.slug}`,
			entity.eventSchemas,
			candidate?.eventSchemas ?? [],
			evolution,
			({ slug }) => (candidate ? { slug, type: "event", entity: entity.slug } : null),
		);
	}
	compareDefinitions(
		"relationship",
		previous.relationshipSchemas,
		next.relationshipSchemas,
		evolution,
		({ slug }) => ({ slug, type: "relationship" }),
	);
	compareDefinitions(
		"signal",
		previous.signalSchemas,
		next.signalSchemas,
		evolution,
		({ slug }) => ({ slug, type: "signal" }),
	);
	return evolution;
};

/** System ingestion and restores keep schemas additive: every non-additive change is refused. */
export const validateAdditiveSchemaEvolution = (previous: PluginManifest, next: PluginManifest) =>
	Effect.gen(function* () {
		const { issues } = diffSchemaEvolution(previous, next);
		if (issues.length > 0) {
			return yield* new SchemaEvolutionError({ issues });
		}
		return yield* Effect.void;
	});

/** The schema an impact names, in `manifest`. */
export const impactTargetDefinition = (
	manifest: PluginManifest,
	target: SchemaImpactTarget | SignalImpactTarget,
) => {
	if (target.type === "entity") {
		return manifest.entitySchemas.find(({ slug }) => slug === target.slug);
	}
	if (target.type === "event") {
		return manifest.entitySchemas
			.find(({ slug }) => slug === target.entity)
			?.eventSchemas.find(({ slug }) => slug === target.slug);
	}
	if (target.type === "relationship") {
		return manifest.relationshipSchemas.find(({ slug }) => slug === target.slug);
	}
	return manifest.signalSchemas.find(({ slug }) => slug === target.slug);
};
