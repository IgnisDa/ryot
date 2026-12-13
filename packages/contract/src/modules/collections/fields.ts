import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { Result, Schema } from "effect";

import type { AppPropertyDefinition, PropertySchema } from "../../schema/property-schema";
import { parsePropertyValuesSafe } from "../../schema/property-values";
import { strictStruct } from "../../schema/utils";

export const CollectionFieldType = Schema.Literals([
	"text",
	"number",
	"boolean",
	"date",
	"datetime",
	"choice",
	"multi-choice",
	"text-list",
]);

export type CollectionFieldType = typeof CollectionFieldType.Type;

const choiceFieldTypes: ReadonlySet<CollectionFieldType> = new Set(["choice", "multi-choice"]);

export const hasCollectionFieldChoices = (type: CollectionFieldType) => choiceFieldTypes.has(type);

const suggestionFieldTypes: ReadonlySet<CollectionFieldType> = new Set(["text", "text-list"]);

export const hasCollectionFieldSuggestions = (type: CollectionFieldType) =>
	suggestionFieldTypes.has(type);

export const CollectionField = strictStruct({
	label: Schema.String,
	required: Schema.Boolean,
	type: CollectionFieldType,
	key: Schema.optional(Schema.String),
	description: Schema.optional(Schema.String),
	choices: Schema.optional(Schema.Array(Schema.String)),
	suggestions: Schema.optional(Schema.Array(Schema.String)),
	defaultValue: Schema.optional(
		Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Array(Schema.String)]),
	),
});

export type CollectionField = typeof CollectionField.Type;

export const KeyedCollectionField = strictStruct({ ...CollectionField.fields, key: Schema.String });
export type KeyedCollectionField = typeof KeyedCollectionField.Type;

export const reservedCollectionFieldKeys: ReadonlySet<string> = new Set([
	"rank",
	"__proto__",
	"prototype",
	"constructor",
]);

const suggestionsOf = (field: KeyedCollectionField) =>
	field.suggestions === undefined ? {} : { suggestions: field.suggestions };

const textListItem = (field: KeyedCollectionField) => ({
	description: "Item",
	type: "string" as const,
	...suggestionsOf(field),
	label: kernelMessage("definition.property.item"),
});

const stringDefault = (value: CollectionField["defaultValue"]) =>
	typeof value === "string" ? { defaultValue: value } : {};

const stringArrayDefault = (value: CollectionField["defaultValue"]) =>
	Array.isArray(value) ? { defaultValue: value } : {};

const staticChoices = (choices: CollectionField["choices"]) => ({
	kind: "static" as const,
	values: (choices ?? []).map((value) => ({ value })),
});

const fieldBase = (field: KeyedCollectionField, position: number) => ({
	position,
	label: field.label,
	description: field.description?.trim() ? field.description : field.label,
	...(field.description?.trim() ? { hint: field.description } : {}),
	...(field.required ? { validation: { required: true as const } } : {}),
});

const fieldProperties: Record<
	CollectionFieldType,
	(field: KeyedCollectionField, base: ReturnType<typeof fieldBase>) => AppPropertyDefinition
> = {
	date: (field, base) => ({ ...base, type: "date", ...stringDefault(field.defaultValue) }),
	datetime: (field, base) => ({ ...base, type: "datetime", ...stringDefault(field.defaultValue) }),
	text: (field, base) => ({
		...base,
		type: "string",
		...suggestionsOf(field),
		...stringDefault(field.defaultValue),
	}),
	"text-list": (field, base) => ({
		...base,
		type: "array",
		items: textListItem(field),
		...stringArrayDefault(field.defaultValue),
	}),
	choice: (field, base) => ({
		...base,
		type: "enum",
		choices: staticChoices(field.choices),
		...stringDefault(field.defaultValue),
	}),
	number: (field, base) => ({
		...base,
		type: "number",
		...(typeof field.defaultValue === "number" ? { defaultValue: field.defaultValue } : {}),
	}),
	boolean: (field, base) => ({
		...base,
		type: "boolean",
		...(typeof field.defaultValue === "boolean" ? { defaultValue: field.defaultValue } : {}),
	}),
	"multi-choice": (field, base) => ({
		...base,
		type: "enum-array",
		choices: staticChoices(field.choices),
		...stringArrayDefault(field.defaultValue),
	}),
};

export const collectionFieldsToPropertySchema = (
	fields: ReadonlyArray<KeyedCollectionField>,
): PropertySchema => ({
	unknownKeys: "strict",
	fields: Object.fromEntries(
		fields.map((field, position) => [
			field.key,
			fieldProperties[field.type](field, fieldBase(field, position)),
		]),
	),
});

export const normalizeCollectionField = (field: CollectionField): CollectionField => {
	const description = field.description?.trim();
	return {
		type: field.type,
		required: field.required,
		label: field.label.trim(),
		...(field.key === undefined ? {} : { key: field.key }),
		...(description ? { description } : {}),
		...(field.choices === undefined
			? {}
			: { choices: field.choices.map((choice) => choice.trim()) }),
		...(field.suggestions === undefined
			? {}
			: { suggestions: field.suggestions.map((suggestion) => suggestion.trim()) }),
		...(field.defaultValue === undefined ? {} : { defaultValue: field.defaultValue }),
	};
};

/** Issues of a list of distinct non-blank values, which `required` lists need and others may omit. */
const listIssues = (
	values: undefined | ReadonlyArray<string>,
	rule: "absent" | "optional" | "required",
	path: (...segments: ReadonlyArray<string>) => ReadonlyArray<string>,
) => {
	if (values === undefined) {
		return rule === "required" ? [path()] : [];
	}
	if (rule === "absent" || values.length === 0 || new Set(values).size !== values.length) {
		return [path()];
	}
	return values.flatMap((value, index) => (value === "" ? [path(String(index))] : []));
};

const collectionFieldIssues = (field: CollectionField, index: number) => {
	const path =
		(...head: ReadonlyArray<string>) =>
		(...segments: ReadonlyArray<string>) => ["fields", String(index), ...head, ...segments];
	return [
		...(field.label === "" ? [path("label")()] : []),
		...listIssues(
			field.choices,
			hasCollectionFieldChoices(field.type) ? "required" : "absent",
			path("choices"),
		),
		...listIssues(
			field.suggestions,
			hasCollectionFieldSuggestions(field.type) ? "optional" : "absent",
			path("suggestions"),
		),
	];
};

const collectionFieldDefaultIssues = (field: KeyedCollectionField, index: number) => {
	if (field.defaultValue === undefined) {
		return [];
	}
	const parsed = parsePropertyValuesSafe({
		properties: { [field.key]: field.defaultValue },
		propertiesSchema: collectionFieldsToPropertySchema([field]),
	});
	return parsed.success ? [] : [["fields", String(index), "defaultValue"]];
};

export const keyedCollectionFieldIssues = (
	fields: ReadonlyArray<KeyedCollectionField>,
	isAcceptedKey: (key: string) => boolean = () => true,
) => {
	const issues: Array<ReadonlyArray<string>> = [];
	const keys = new Set<string>();
	for (const [index, field] of fields.entries()) {
		issues.push(...collectionFieldIssues(field, index));
		if (
			field.key.trim() === "" ||
			keys.has(field.key) ||
			reservedCollectionFieldKeys.has(field.key) ||
			!isAcceptedKey(field.key)
		) {
			issues.push(["fields", String(index), "key"]);
		}
		keys.add(field.key);
	}
	if (issues.length === 0) {
		issues.push(...fields.flatMap(collectionFieldDefaultIssues));
	}
	return issues;
};

const isNormalizedCollectionField = (field: KeyedCollectionField) => {
	const normalized = normalizeCollectionField(field);
	return (
		normalized.label === field.label &&
		normalized.description === field.description &&
		(normalized.choices ?? []).every((choice, index) => choice === field.choices?.[index]) &&
		(normalized.suggestions ?? []).every(
			(suggestion, index) => suggestion === field.suggestions?.[index],
		)
	);
};

export const decodeCollectionFields = (
	input: unknown,
): Result.Result<ReadonlyArray<KeyedCollectionField>, string> => {
	const decoded = Schema.decodeUnknownResult(Schema.Array(KeyedCollectionField))(
		input === undefined ? [] : input,
	);
	if (Result.isFailure(decoded)) {
		return Result.fail("Invalid collection field declarations");
	}
	const fields = decoded.success;
	if (!fields.every(isNormalizedCollectionField) || keyedCollectionFieldIssues(fields).length > 0) {
		return Result.fail("Invalid collection field declaration");
	}
	return Result.succeed(fields);
};
