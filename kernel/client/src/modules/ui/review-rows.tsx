import {
	type AppPropertyDefinition,
	getOrderedPropertySchemaFieldEntries,
	type PropertySchema,
} from "@ryot-io/contract/schema/property-schema";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import { useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import {
	isFixedEnumProperty,
	schemaChoiceLabel,
	type SchemaFormValues,
	toSchemaFormPayload,
} from "@ryot-io/plugin-ui-sdk/schema-form";

type Translate = (message: Message) => Text;

type SchemaReviewRow = { readonly label: string; readonly value: string };

const choiceLabel = (
	formatters: Formatters,
	t: Translate,
	property: AppPropertyDefinition,
	value: string,
) => {
	if (
		(property.type !== "enum" && property.type !== "enum-array") ||
		property.choices.kind !== "static"
	) {
		return value;
	}
	const choice = property.choices.values.find((candidate) => candidate.value === value);
	return choice === undefined ? value : schemaChoiceLabel(choice, t, formatters);
};

const primitiveValue = (
	formatters: Formatters,
	t: Translate,
	property: AppPropertyDefinition,
	value: unknown,
) => {
	if (typeof value === "boolean") {
		return t(kernelMessage(value ? "common.value.yes" : "common.value.no"));
	}
	if (typeof value === "string") {
		return choiceLabel(formatters, t, property, value);
	}
	return typeof value === "number" ? formatters.number().format(value) : "";
};

const reviewPropertyRows = (
	formatters: Formatters,
	t: Translate,
	property: AppPropertyDefinition,
	value: unknown,
	label: string,
): readonly SchemaReviewRow[] => {
	if (value === undefined || isFixedEnumProperty(property)) {
		return [];
	}
	if (property.secret) {
		return [{ label, value: t(kernelMessage("client.ui.review-rows.hidden")) }];
	}
	if (property.type === "string" && property.format?.kind === "upload") {
		return [{ label, value: t(kernelMessage("client.ui.review-rows.attached")) }];
	}
	if (property.type === "string" && property.format?.kind === "oauth-connection") {
		return [
			{
				label,
				value: t(
					value === null
						? kernelMessage("client.ui.review-rows.not-set")
						: kernelMessage("client.ui.review-rows.connected"),
				),
			},
		];
	}
	if (value === null) {
		return [{ label, value: t(kernelMessage("client.ui.review-rows.not-set")) }];
	}
	if (property.type === "object" && property.validation?.asset) {
		return [{ label, value: t(kernelMessage("client.ui.review-rows.attached")) }];
	}
	if (property.type === "object" && typeof value === "object" && !Array.isArray(value)) {
		return getOrderedPropertySchemaFieldEntries(property.properties).flatMap(([key, child]) =>
			reviewPropertyRows(
				formatters,
				t,
				child,
				Reflect.get(value, key),
				t(
					kernelMessage("client.ui.review-rows.nested-label", {
						parent: label,
						child: formatDisplayText(t, child.label),
					}),
				),
			),
		);
	}
	if (property.type === "array" && Array.isArray(value)) {
		return value.flatMap((item, index) =>
			reviewPropertyRows(
				formatters,
				t,
				property.items,
				item,
				t(kernelMessage("client.ui.review-rows.list-item-label", { label, position: index + 1 })),
			),
		);
	}
	if (Array.isArray(value)) {
		return [
			{
				label,
				value: formatters
					.list()
					.format(value.map((item) => primitiveValue(formatters, t, property, item))),
			},
		];
	}
	return [{ label, value: primitiveValue(formatters, t, property, value) }];
};

export const schemaReviewRows = (
	formatters: Formatters,
	t: Translate,
	schema: PropertySchema,
	values: SchemaFormValues,
): readonly SchemaReviewRow[] => {
	const input = toSchemaFormPayload(schema, values);
	return getOrderedPropertySchemaFieldEntries(schema.fields).flatMap(([key, property]) =>
		reviewPropertyRows(formatters, t, property, input[key], formatDisplayText(t, property.label)),
	);
};

export function SchemaReviewRowList(props: { readonly rows: readonly SchemaReviewRow[] }) {
	const t = useT();
	if (props.rows.length === 0) {
		return (
			<p className="text-body text-text-muted">
				{t(kernelMessage("client.ui.wizard.service.nothing-needed"))}
			</p>
		);
	}
	return (
		<div className="flex flex-col gap-2">
			{props.rows.map((row) => (
				<div
					key={row.label}
					className="flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3"
				>
					<span className="text-label text-text-muted sm:w-40">{row.label}</span>
					<span className="min-w-0 flex-1 text-body font-medium text-text">{row.value}</span>
				</div>
			))}
		</div>
	);
}
