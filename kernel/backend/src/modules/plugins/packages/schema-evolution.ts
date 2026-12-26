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
	if (behavior.type === "string" && behavior.format?.kind === "multiline") {
		const { format: _format, ...unformatted } = behavior;
		return unformatted;
	}
	return behavior;
};

const compareProperty = (
	path: string,
	previous: AppPropertyDefinition<unknown>,
	next: AppPropertyDefinition<unknown>,
	issues: Array<SchemaEvolutionIssue>,
) => {
	if (previous.type !== next.type) {
		issues.push({ path, code: "property_type_changed" });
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
			issues.push({ path, code: "enum_narrowed" });
		}
	}
	if (previous.type === "object" && next.type === "object") {
		compareFields(path, previous.properties, next.properties, issues);
	}
	if (previous.type === "array" && next.type === "array") {
		compareProperty(`${path}[]`, previous.items, next.items, issues);
	}
	if (!jsonValueEquals(comparableProperty(previous), comparableProperty(next))) {
		issues.push({ path, code: "property_changed" });
	}
};

const compareFields = (
	path: string,
	previous: PropertySchema<unknown>["fields"],
	next: PropertySchema<unknown>["fields"],
	issues: Array<SchemaEvolutionIssue>,
) => {
	for (const [key, previousProperty] of Object.entries(previous)) {
		const nextProperty = next[key];
		if (nextProperty) {
			compareProperty(`${path}.${key}`, previousProperty, nextProperty, issues);
		} else {
			issues.push({ path: `${path}.${key}`, code: "property_removed" });
		}
	}
	for (const [key, nextProperty] of Object.entries(next)) {
		if (!previous[key] && isAppPropertyRequired(nextProperty)) {
			issues.push({ path: `${path}.${key}`, code: "required_property_added" });
		}
	}
};

const comparePropertySchema = (
	path: string,
	previous: PropertySchema<unknown>,
	next: PropertySchema<unknown>,
	issues: Array<SchemaEvolutionIssue>,
) => {
	compareFields(path, previous.fields, next.fields, issues);
	if (
		!jsonValueEquals(
			{ rules: previous.rules, unknownKeys: previous.unknownKeys },
			{ rules: next.rules, unknownKeys: next.unknownKeys },
		)
	) {
		issues.push({ path, code: "schema_changed" });
	}
};

const compareDefinitions = <Definition extends PropertySchemaDefinition>(
	kind: string,
	previous: ReadonlyArray<Definition>,
	next: ReadonlyArray<Definition>,
	issues: Array<SchemaEvolutionIssue>,
) => {
	const nextBySlug = new Map(next.map((definition) => [definition.slug, definition]));
	for (const previousDefinition of previous) {
		const path = `${kind}:${previousDefinition.slug}`;
		const nextDefinition = nextBySlug.get(previousDefinition.slug);
		if (!nextDefinition) {
			issues.push({ path, code: "schema_removed" });
			continue;
		}
		comparePropertySchema(
			path,
			previousDefinition.propertiesSchema,
			nextDefinition.propertiesSchema,
			issues,
		);
	}
};

const schemaEvolutionIssues = (previous: PluginManifest, next: PluginManifest) => {
	const issues: Array<SchemaEvolutionIssue> = [];
	if (previous.metadata.packageId !== next.metadata.packageId) {
		issues.push({ code: "schema_changed", path: "metadata.packageId" });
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
			issues.push({
				code: "schema_changed",
				path: `entity:${entity.slug}.mergeIdentityProperties`,
			});
		}
	}
	for (const relationship of previous.relationshipSchemas) {
		const candidate = next.relationshipSchemas.find(({ slug }) => slug === relationship.slug);
		if (candidate && relationship.keyed !== candidate.keyed) {
			issues.push({ code: "schema_changed", path: `relationship:${relationship.slug}.keyed` });
		}
		if (
			candidate &&
			(relationship.sourceEntitySchemaSlug !== candidate.sourceEntitySchemaSlug ||
				relationship.targetEntitySchemaSlug !== candidate.targetEntitySchemaSlug)
		) {
			issues.push({ code: "schema_changed", path: `relationship:${relationship.slug}.endpoints` });
		}
	}
	for (const provider of previous.providers) {
		const candidate = next.providers.find(({ slug }) => slug === provider.slug);
		if (candidate && provider.rootEntitySchemaSlug !== candidate.rootEntitySchemaSlug) {
			issues.push({
				code: "schema_changed",
				path: `provider:${provider.slug}.rootEntitySchemaSlug`,
			});
		}
	}
	if (previous.userSettingsSchema) {
		if (!next.userSettingsSchema) {
			issues.push({ path: "userSettings", code: "schema_removed" });
		} else {
			comparePropertySchema(
				"userSettings",
				previous.userSettingsSchema,
				next.userSettingsSchema,
				issues,
			);
		}
	}
	compareDefinitions("entity", previous.entitySchemas, next.entitySchemas, issues);
	for (const entity of previous.entitySchemas) {
		const candidate = next.entitySchemas.find(({ slug }) => slug === entity.slug);
		if (candidate) {
			const path = `event:${entity.slug}`;
			compareDefinitions(path, entity.eventSchemas, candidate.eventSchemas, issues);
			const previousEvents = new Map(entity.eventSchemas.map((event) => [event.slug, event]));
			for (const event of candidate.eventSchemas) {
				const previousEvent = previousEvents.get(event.slug);
				const changesExistingGroup =
					previousEvent !== undefined &&
					!jsonValueEquals(previousEvent.eventGroup ?? null, event.eventGroup ?? null);
				const groupsExistingEvents =
					previousEvent === undefined &&
					event.eventGroup?.dependents.some(({ eventSchemaSlug }) =>
						previousEvents.has(eventSchemaSlug),
					);
				if (changesExistingGroup || groupsExistingEvents) {
					issues.push({ code: "schema_changed", path: `${path}:${event.slug}.eventGroup` });
				}
			}
		}
	}
	compareDefinitions(
		"relationship",
		previous.relationshipSchemas,
		next.relationshipSchemas,
		issues,
	);
	compareDefinitions("signal", previous.signalSchemas, next.signalSchemas, issues);
	return issues;
};

export const validateAdditiveSchemaEvolution = (previous: PluginManifest, next: PluginManifest) =>
	Effect.gen(function* () {
		const issues = schemaEvolutionIssues(previous, next);
		if (issues.length > 0) {
			return yield* new SchemaEvolutionError({ issues });
		}
		return yield* Effect.void;
	});
