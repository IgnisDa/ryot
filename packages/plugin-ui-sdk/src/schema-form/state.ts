import { isJsonValue, type JsonValue } from "@ryot-io/contract/schema/json";
import {
	type AppArrayPropertyValidation,
	type AppChoice,
	type AppChoices,
	type AppPropertyDefinition,
	getOrderedPropertySchemaFieldEntries,
	getPropertySchemaValueAtPath,
	isPropertySchemaPathEffectivelyRequired,
	isPropertySchemaPathHidden,
	type PropertySchema,
	type PropertyValidationIssue,
} from "@ryot-io/contract/schema/property-schema";
import { hasPropertySecrets } from "@ryot-io/contract/schema/property-secrets";
import {
	decodePropertyValues,
	parsePropertyValuesSafe,
} from "@ryot-io/contract/schema/property-values";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Result } from "effect";

export type SchemaFormMode = "edit" | "create";
export type SchemaFormValue = JsonValue | undefined;
export type SchemaFormValues = Readonly<Record<string, unknown>>;
export type SchemaFormControl =
	| "list"
	| "text"
	| "file"
	| "asset"
	| "chips"
	| "select"
	| "assets"
	| "object"
	| "switch"
	| "timezone"
	| "suggested"
	| "segmented"
	| "multi-select"
	| "oauth-connection";
export type SchemaFormField = {
	readonly key: string;
	readonly label: Text;
	readonly secret: boolean;
	readonly readOnly: boolean;
	readonly required: boolean;
	readonly hint: Text | undefined;
	readonly control: SchemaFormControl;
	readonly property: AppPropertyDefinition;
	readonly oauthProvider: string | undefined;
	readonly choices: undefined | StaticAppChoices;
	readonly format: undefined | SchemaFormTextFormat;
	readonly suggestions: undefined | readonly string[];
	readonly arrayItem: undefined | AppPropertyDefinition;
	readonly type: "assets" | AppPropertyDefinition["type"];
	readonly allowedFileExtensions: undefined | readonly string[];
	readonly arrayValidation: undefined | AppArrayPropertyValidation;
};

type SchemaFormTranslate = (message: Message) => Text;

type StaticAppChoices = Extract<AppChoices, { readonly kind: "static" }>;

type SchemaFormTextFormat = "url" | "date" | "email" | "datetime" | "multiline";

export const schemaChoiceLabel = (
	choice: AppChoice,
	t: SchemaFormTranslate,
	formatters: Formatters,
) =>
	formatDisplayText(
		t,
		choice.kind === "region"
			? (formatters.displayNames({ type: "region" }).of(choice.value) ?? choice.value)
			: (choice.label ?? choice.value),
	);

/**
 * Labelled choices keep their declared order unless the set asks for label order. Region choices
 * follow, sorted by the names they render as in the viewer's locale.
 */
export const schemaChoiceOptions = (
	choices: undefined | StaticAppChoices,
	t: SchemaFormTranslate,
	formatters: Formatters,
) => {
	const option = (choice: AppChoice) => ({
		value: choice.value,
		label: schemaChoiceLabel(choice, t, formatters),
	});
	const byLabel = (left: ReturnType<typeof option>, right: ReturnType<typeof option>) =>
		formatters.compareText(left.label, right.label);
	const values = choices?.values ?? [];
	const labelled = values.filter((choice) => choice.kind !== "region").map(option);
	return [
		...(choices?.order === "label" ? labelled.sort(byLabel) : labelled),
		...values
			.filter((choice) => choice.kind === "region")
			.map(option)
			.sort(byLabel),
	];
};

export const isFixedEnumProperty = (property: AppPropertyDefinition) =>
	property.type === "enum" &&
	property.defaultValue !== undefined &&
	property.choices.kind === "static" &&
	property.choices.values.length === 1;

const isAssetProperty = (property: AppPropertyDefinition) =>
	property.type === "object" && property.validation?.asset === true;

const schemaFieldControl = (
	property: AppPropertyDefinition,
	t: SchemaFormTranslate,
): SchemaFormControl => {
	if (isAssetProperty(property)) {
		return "asset";
	}
	if (property.type === "object") {
		return "object";
	}
	if (property.type === "boolean") {
		return "switch";
	}
	if (property.type === "string") {
		if (property.format?.kind === "upload") {
			return "file";
		}
		if (property.format?.kind === "oauth-connection") {
			return "oauth-connection";
		}
		if (property.format?.kind === "timezone") {
			return "timezone";
		}
		if (property.suggestions !== undefined) {
			return "suggested";
		}
	}
	if (property.type === "enum-array") {
		return "multi-select";
	}
	if (property.type === "array") {
		if (isAssetProperty(property.items)) {
			return "assets";
		}
		return property.items.type === "string" && property.items.suggestions !== undefined
			? "suggested"
			: "list";
	}
	if (property.type !== "enum" || property.choices.kind !== "static") {
		return "text";
	}
	const choices = property.choices.values;
	if (choices.length > 8) {
		return "select";
	}
	return choices.length > 1 &&
		choices.length <= 3 &&
		choices.every(
			(choice) =>
				choice.kind !== "region" && formatDisplayText(t, choice.label ?? choice.value).length <= 12,
		)
		? "segmented"
		: "chips";
};

const stringSuggestions = (property: AppPropertyDefinition) =>
	property.type === "string" ? property.suggestions : undefined;

export const describeSchemaFormField = (
	key: string,
	property: AppPropertyDefinition,
	mode: SchemaFormMode,
	t: SchemaFormTranslate,
	required = property.validation?.required === true,
): SchemaFormField => {
	const control = schemaFieldControl(property, t);
	let format: undefined | SchemaFormTextFormat;
	if (property.type === "date" || property.type === "datetime") {
		format = property.type;
	} else if (
		property.type === "string" &&
		(property.format?.kind === "email" || property.format?.kind === "multiline")
	) {
		format = property.format.kind;
	} else if (
		property.type === "string" &&
		(property.format?.kind === "url" || property.format?.kind === "server-url")
	) {
		format = "url";
	}
	return {
		key,
		format,
		control,
		property,
		required,
		secret: property.secret === true,
		label: formatDisplayText(t, property.label),
		type: control === "assets" ? "assets" : property.type,
		readOnly: mode === "edit" && property.immutable === true,
		arrayItem: property.type === "array" ? property.items : undefined,
		hint: property.hint === undefined ? undefined : formatDisplayText(t, property.hint),
		suggestions: stringSuggestions(property.type === "array" ? property.items : property),
		arrayValidation:
			property.type === "array" || property.type === "enum-array" ? property.validation : undefined,
		oauthProvider:
			property.type === "string" && property.format?.kind === "oauth-connection"
				? property.format.provider
				: undefined,
		allowedFileExtensions:
			property.type === "string" && property.format?.kind === "upload"
				? property.format.allowedFileExtensions
				: undefined,
		choices:
			(property.type === "enum" || property.type === "enum-array") &&
			property.choices.kind === "static"
				? property.choices
				: undefined,
	};
};

export const isJsonObjectValue = (value: unknown): value is Readonly<Record<string, JsonValue>> =>
	isObjectRecord(value) && isJsonValue(value);

export const propertyFormDefault = (
	property: AppPropertyDefinition,
	timeZone: string,
): SchemaFormValue => {
	if (isJsonValue(property.defaultValue)) {
		return property.defaultValue;
	}
	if (property.type === "boolean" && property.validation?.required) {
		return false;
	}
	return property.type === "string" && property.format?.kind === "timezone" ? timeZone : undefined;
};

export const initialSchemaFormValues = (
	schema: PropertySchema,
	timeZone: string = deviceTimeZone(),
	stored: Readonly<Record<string, unknown>> = {},
): SchemaFormValues => ({
	...(schema.unknownKeys === "passthrough"
		? Object.fromEntries(
				Object.entries(stored).filter((entry): entry is [string, JsonValue] =>
					isJsonValue(entry[1]),
				),
			)
		: {}),
	...Object.fromEntries(
		getOrderedPropertySchemaFieldEntries(schema.fields).map(([key, property]) => [
			key,
			isJsonValue(stored[key]) ? stored[key] : propertyFormDefault(property, timeZone),
		]),
	),
});

const emptiedText = (defaultValue: unknown) => {
	if (defaultValue === undefined) {
		return undefined;
	}
	return defaultValue === "" ? "" : null;
};

const propertyPayload = (
	property: AppPropertyDefinition,
	value: unknown,
	path: readonly string[],
	schema: PropertySchema,
	input: SchemaFormValues,
	addressable: boolean,
	mode: SchemaFormMode,
	original: unknown,
): SchemaFormValue => {
	if (addressable && isPropertySchemaPathHidden(schema, path, input)) {
		return undefined;
	}
	if (
		mode === "edit" &&
		property.type === "array" &&
		hasPropertySecrets(property) &&
		JSON.stringify(value) === JSON.stringify(original)
	) {
		return undefined;
	}
	if (isFixedEnumProperty(property) && isJsonValue(property.defaultValue)) {
		return property.defaultValue;
	}
	if (value === undefined) {
		return propertyFormDefault(property, deviceTimeZone());
	}
	if (value === null) {
		return null;
	}
	// A text field someone emptied holds no answer: it is left out, or cleared where a default would return.
	if (property.type === "string" && value === "") {
		return emptiedText(property.defaultValue);
	}
	if (property.type === "object" && isJsonObjectValue(value)) {
		const entries: [string, JsonValue][] = [];
		if (property.unknownKeys === "passthrough" || property.unknownKeys === "strict") {
			for (const [key, child] of Object.entries(value)) {
				if (!Object.hasOwn(property.properties, key) && isJsonValue(child)) {
					entries.push([key, child]);
				}
			}
		}
		for (const [key, child] of Object.entries(property.properties)) {
			const next = propertyPayload(
				child,
				value[key],
				[...path, key],
				schema,
				input,
				addressable,
				mode,
				isJsonObjectValue(original) ? original[key] : undefined,
			);
			if (next !== undefined) {
				entries.push([key, next]);
			}
		}
		return Object.fromEntries(entries);
	}
	if (property.type === "array" && Array.isArray(value)) {
		return value.map((item, index) =>
			item === ""
				? ""
				: (propertyPayload(
						property.items,
						item,
						[...path, String(index)],
						schema,
						input,
						false,
						"create",
						undefined,
					) ?? null),
		);
	}
	return isJsonValue(value) ? value : undefined;
};

const rawPayload = (
	schema: PropertySchema,
	values: SchemaFormValues,
	mode: SchemaFormMode = "create",
	original: SchemaFormValues = {},
): Record<string, JsonValue> => {
	const payload = new Map<string, JsonValue>();
	if (schema.unknownKeys === "passthrough") {
		for (const [key, value] of Object.entries(original)) {
			if (!Object.hasOwn(schema.fields, key) && isJsonValue(value)) {
				payload.set(key, value);
			}
		}
	}
	for (const [key, property] of Object.entries(schema.fields)) {
		const value = propertyPayload(
			property,
			values[key],
			[key],
			schema,
			values,
			true,
			mode,
			original[key],
		);
		if (value !== undefined) {
			payload.set(key, value);
		}
	}
	return Object.fromEntries(payload);
};

export const schemaFormInput = (
	schema: PropertySchema,
	values: SchemaFormValues,
): SchemaFormValues => {
	const seeded = { ...initialSchemaFormValues(schema), ...values };
	const decoded = decodePropertyValues(schema, rawPayload(schema, seeded));
	let input: SchemaFormValues = Result.isSuccess(decoded) ? decoded.success : seeded;
	const fields = Object.keys(schema.fields).length + (schema.rules?.length ?? 0);
	for (let pass = 0; pass <= fields; pass++) {
		const next = rawPayload(schema, input);
		if (JSON.stringify(next) === JSON.stringify(input)) {
			return next;
		}
		input = next;
	}
	return input;
};

export const describeSchemaFormFields = (
	schema: PropertySchema,
	t: SchemaFormTranslate,
	values: SchemaFormValues = {},
	mode: SchemaFormMode = "create",
) => {
	const input = schemaFormInput(schema, values);
	return {
		fields: getOrderedPropertySchemaFieldEntries(schema.fields).flatMap(([key, property]) =>
			isPropertySchemaPathHidden(schema, [key], input) || isFixedEnumProperty(property)
				? []
				: [
						describeSchemaFormField(
							key,
							property,
							mode,
							t,
							isPropertySchemaPathEffectivelyRequired(schema, [key], input),
						),
					],
		),
	};
};

const retainedSecretPaths = (
	property: AppPropertyDefinition,
	value: unknown,
	path: readonly string[],
	original: unknown,
): readonly (readonly string[])[] => {
	if (property.secret && (value === undefined || value === "")) {
		return [path];
	}
	if (
		property.type === "array" &&
		hasPropertySecrets(property) &&
		JSON.stringify(value) === JSON.stringify(original)
	) {
		return [path];
	}
	if (property.type === "object" && isJsonObjectValue(value)) {
		return Object.entries(property.properties).flatMap(([key, child]) =>
			retainedSecretPaths(
				child,
				value[key],
				[...path, key],
				isJsonObjectValue(original) ? original[key] : undefined,
			),
		);
	}
	return [];
};

const schemaFormSubmission = (
	schema: PropertySchema,
	values: SchemaFormValues,
	mode: SchemaFormMode,
	original: SchemaFormValues,
) => {
	const payload = rawPayload(schema, schemaFormInput(schema, values), mode, original);
	const parsed = parsePropertyValuesSafe({
		properties: payload,
		propertiesSchema: schema,
		allowedMissingRequiredPaths:
			mode === "edit"
				? Object.entries(schema.fields).flatMap(([key, property]) =>
						retainedSecretPaths(property, values[key], [key], original[key]),
					)
				: [],
	});
	return { parsed, payload };
};

const numberMessage = (
	property: Extract<AppPropertyDefinition, { readonly type: "number" | "integer" }>,
	value: unknown,
) => {
	const { minimum, maximum } = property.validation ?? {};
	const number = property.type === "integer" ? Number.isInteger(value) : Number.isFinite(value);
	if (!number || (minimum === undefined && maximum === undefined)) {
		return kernelMessage(
			property.type === "integer" ? "ui.schema-form.whole-number" : "ui.schema-form.number",
		);
	}
	if (minimum === undefined) {
		return kernelMessage("ui.schema-form.at-most", { maximum: maximum ?? 0 });
	}
	return maximum === undefined
		? kernelMessage("ui.schema-form.at-least", { minimum })
		: kernelMessage("ui.schema-form.between", { minimum, maximum });
};

const stringMessage = (
	property: Extract<AppPropertyDefinition, { readonly type: "string" }>,
	value: unknown,
) => {
	const length = typeof value === "string" ? value.length : 0;
	const { minLength, maxLength } = property.validation ?? {};
	if (minLength !== undefined && length < minLength) {
		return kernelMessage("ui.schema-form.too-short", { count: minLength });
	}
	if (maxLength !== undefined && length > maxLength) {
		return kernelMessage("ui.schema-form.too-long", { count: maxLength });
	}
	const format = property.format?.kind;
	if (format === "url" || format === "server-url") {
		return kernelMessage("ui.schema-form.url");
	}
	return kernelMessage(format === "email" ? "ui.schema-form.email" : "ui.schema-form.invalid");
};

/** Says what a field takes, in place of the validator's own words for what it was given. */
const issueMessage = (property: undefined | AppPropertyDefinition, value: unknown): Message => {
	if (property === undefined) {
		return kernelMessage("ui.schema-form.invalid");
	}
	if (value === undefined || value === null || value === "") {
		return kernelMessage("ui.schema-form.required", { label: property.label });
	}
	if (property.type === "number" || property.type === "integer") {
		return numberMessage(property, value);
	}
	if (property.type === "string") {
		return stringMessage(property, value);
	}
	if (property.type === "date" || property.type === "datetime") {
		return kernelMessage("ui.schema-form.date");
	}
	if (property.type === "enum") {
		return kernelMessage("ui.schema-form.choice");
	}
	if (property.type === "array" || property.type === "enum-array") {
		const { minItems, maxItems } = property.validation ?? {};
		const count = Array.isArray(value) ? value.length : 0;
		if (minItems !== undefined && count < minItems) {
			return kernelMessage("ui.schema-form.too-few", { count: minItems });
		}
		if (maxItems !== undefined && count > maxItems) {
			return kernelMessage("ui.schema-form.too-many", { count: maxItems });
		}
	}
	return kernelMessage("ui.schema-form.invalid");
};

export const schemaFormIssues = (
	schema: PropertySchema,
	values: SchemaFormValues,
	t: SchemaFormTranslate,
	mode: SchemaFormMode = "create",
	original: SchemaFormValues = {},
): readonly PropertyValidationIssue[] => {
	const { payload, parsed: result } = schemaFormSubmission(schema, values, mode, original);
	return result.success
		? []
		: result.issues.map((issue) => {
				let property: undefined | AppPropertyDefinition = schema.fields[issue.path[0] ?? ""];
				for (const segment of issue.path.slice(1)) {
					if (property?.type === "array") {
						property = property.items;
					} else if (property?.type === "object") {
						property = property.properties[segment];
					} else {
						property = undefined;
					}
				}
				return {
					path: issue.path,
					message: t(issueMessage(property, getPropertySchemaValueAtPath(payload, issue.path))),
				};
			});
};

export const validateSchemaFormValues = (
	schema: PropertySchema,
	values: SchemaFormValues,
	t: SchemaFormTranslate,
	mode: SchemaFormMode = "create",
	original: SchemaFormValues = {},
): ReadonlyMap<string, string> => {
	const errors = new Map<string, string>();
	for (const issue of schemaFormIssues(schema, values, t, mode, original)) {
		const key = issue.path[0] ?? "";
		if (!errors.has(key)) {
			errors.set(key, issue.message);
		}
	}
	return errors;
};

export const toSchemaFormPayload = (
	schema: PropertySchema,
	values: SchemaFormValues,
	mode: SchemaFormMode = "create",
	original: SchemaFormValues = {},
): Record<string, JsonValue> => {
	const { parsed, payload } = schemaFormSubmission(schema, values, mode, original);
	return parsed.success
		? Object.fromEntries(
				Object.entries(parsed.data).filter((entry): entry is [string, JsonValue] =>
					isJsonValue(entry[1]),
				),
			)
		: payload;
};
