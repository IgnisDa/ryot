import { type ValidationIssue, validationIssueMessage } from "@ryot-io/contract/errors";
import { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { isJsonValue, type JsonValue } from "@ryot-io/contract/schema/json";
import {
	type AppPropertyDefinition,
	getOrderedPropertySchemaFieldEntries,
	isPropertySchemaPathEffectivelyRequired,
	isPropertySchemaPathHidden,
	type PropertySchema,
	type PropertyValidationIssue,
} from "@ryot-io/contract/schema/property-schema";
import { hasPropertySecrets } from "@ryot-io/contract/schema/property-secrets";
import { deviceTimeZone } from "@ryot-io/contract/schema/time-zone";
import { formatDisplayText } from "@ryot-io/i18n/format";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useForm } from "@tanstack/react-form";
import { Schema } from "effect";
import { type ReactNode, type RefObject, useId, useLayoutEffect, useRef, useState } from "react";

import { Button, IconButton } from "../button";
import { ChipRadioGroup } from "../chip-radio-group";
import { toDateTimeInput } from "../datetime";
import { AppIcon } from "../icon";
import { SegmentedControl } from "../segmented-control";
import { MultiSelect, Select } from "../select";
import { submitForm } from "../submit-form";
import { RowGroup, useInsideCard } from "../surface";
import { SwitchRow } from "../switch-row";
import { TagInput } from "../tag-input";
import { FieldMessage, TextArea, TextField } from "../text-field";
import { SchemaAssetField } from "./asset/field";
import type { SchemaAssetUpload } from "./asset/upload";
import { DateTimeControl } from "./datetime-control";
import { pickBrowserMediaFile, pickBrowserUploadFile } from "./file/browser-file";
import { SchemaFileField } from "./file/field";
import type { SchemaFileUpload } from "./file/upload";
import type { SchemaOAuthConnect } from "./oauth/connect";
import { SchemaOAuthField } from "./oauth/field";
import {
	describeSchemaFormField,
	describeSchemaFormFields,
	initialSchemaFormValues,
	isFixedEnumProperty,
	isJsonObjectValue,
	propertyFormDefault,
	schemaChoiceOptions,
	type SchemaFormControl,
	type SchemaFormField,
	schemaFormInput,
	schemaFormIssues,
	type SchemaFormMode,
	type SchemaFormValue,
	type SchemaFormValues,
	validateSchemaFormValues,
} from "./state";

const emptyValues: { readonly fields: SchemaFormValues } = { fields: {} };

export type SchemaFormApi = ReturnType<typeof useSchemaForm>;

export type SchemaAssetRenderer = (asset: AssetLocator) => ReactNode;
type NodeProps = {
	readonly value: unknown;
	readonly addressable: boolean;
	readonly mode: SchemaFormMode;
	readonly path: readonly string[];
	readonly input: SchemaFormValues;
	readonly context: SchemaFormProps;
	readonly property: AppPropertyDefinition;
	readonly issues: readonly PropertyValidationIssue[];
	readonly onChange: (value: SchemaFormValue) => void;
	readonly item?: undefined | { readonly index: number; readonly actions: ReactNode };
};

type SchemaFormProps = {
	readonly title?: Text;
	readonly timeZone?: string;
	readonly form: SchemaFormApi;
	readonly onChange: () => void;
	readonly mode?: SchemaFormMode;
	readonly schema: PropertySchema;
	readonly onReorder?: () => void;
	readonly oauthDisabledReason?: Text;
	readonly uploadFile: SchemaFileUpload;
	readonly uploadAsset?: SchemaAssetUpload;
	readonly connectOAuth?: SchemaOAuthConnect;
	readonly renderAsset?: SchemaAssetRenderer;
	/** Fields left out of the form, which keep the values it was given. */
	readonly hidden?: undefined | readonly string[];
	/** Fields shown first, in this order. */
	readonly leading?: undefined | readonly string[];
	readonly validationIssues?: readonly ValidationIssue[];
};

export function useSchemaForm(props: {
	mode?: SchemaFormMode;
	onSubmit: (values: SchemaFormValues) => void;
	schemas: readonly (undefined | PropertySchema)[];
}) {
	const t = useT();
	return useForm({
		defaultValues: emptyValues,
		onSubmit: ({ value }) => props.onSubmit(value.fields),
		errorVisibility: ({ state }) => state.submissionAttempts > 0,
		validators: [
			{
				triggers: [],
				run: ({ value, formApi, createErrorMap }) => {
					const issues = props.schemas.flatMap((schema) =>
						schema === undefined
							? []
							: [
									...validateSchemaFormValues(
										schema,
										value.fields,
										t,
										props.mode ?? "create",
										formApi.defaultValues.fields,
									),
								],
					);
					if (issues.length === 0) {
						return undefined;
					}
					const errors = createErrorMap();
					errors.addFormError(issues.map(([, message]) => message).join("; "));
					return errors;
				},
			},
		],
	});
}

const textValue = (value: unknown) =>
	typeof value === "string" || typeof value === "number" || typeof value === "boolean"
		? String(value)
		: "";
const objectValue = (value: unknown): Readonly<Record<string, JsonValue>> =>
	isJsonObjectValue(value) ? value : {};
const arrayValue = (value: unknown): readonly JsonValue[] =>
	Array.isArray(value) ? value.filter(isJsonValue) : [];
const isAsset = Schema.is(AssetLocator);
const clearableControls: ReadonlySet<SchemaFormControl> = new Set<SchemaFormControl>([
	"chips",
	"select",
	"object",
	"timezone",
	"segmented",
	"oauth-connection",
]);
const samePath = (left: readonly string[], right: readonly string[]) =>
	left.length === right.length && left.every((part, index) => part === right[index]);

/** Keeps the text as typed, such as "22." on the way to "22.5", while its number goes to the form. */
function NumberControl(props: {
	readonly label: Text;
	readonly value: string;
	readonly whole: boolean;
	readonly secret: boolean;
	readonly onChange: (value: SchemaFormValue) => void;
}) {
	const [draft, setDraft] = useState<string>();
	return (
		<TextField
			density="compact"
			aria-label={props.label}
			value={draft ?? props.value}
			onBlur={() => setDraft(undefined)}
			type={props.secret ? "password" : "text"}
			autoComplete={props.secret ? "off" : undefined}
			inputMode={props.whole ? "numeric" : "decimal"}
			onChange={(event) => {
				const text = event.currentTarget.value;
				setDraft(text);
				if (text.trim() === "") {
					props.onChange(null);
				} else {
					props.onChange(Number.isFinite(Number(text)) ? Number(text) : text);
				}
			}}
		/>
	);
}

function ObjectControl(props: NodeProps & { readonly excluded?: readonly string[] }) {
	if (props.property.type !== "object") {
		return null;
	}
	const values = objectValue(props.value);
	const fields = getOrderedPropertySchemaFieldEntries(props.property.properties);
	return (
		<div className="flex min-w-0 flex-col gap-4 rounded-lg border border-border bg-surface p-3.5">
			{props.item === undefined ? null : (
				<div className="-my-1 flex items-center justify-between gap-2">
					<span className="text-label font-medium text-text-muted tabular-nums">
						{props.item.index + 1}
					</span>
					{props.item.actions}
				</div>
			)}
			{fields.map(([key, property]) => {
				if (props.excluded?.includes(key)) {
					return null;
				}
				return (
					<SchemaNode
						{...props}
						key={key}
						item={undefined}
						property={property}
						path={[...props.path, key]}
						value={
							Object.hasOwn(values, key)
								? values[key]
								: propertyFormDefault(property, props.context.timeZone ?? deviceTimeZone())
						}
						onChange={(value) => {
							const next = { ...values, [key]: value };
							if (value === undefined) {
								delete next[key];
							}
							props.onChange(
								Object.fromEntries(
									Object.entries(next).filter(
										(entry): entry is [string, JsonValue] => entry[1] !== undefined,
									),
								),
							);
						}}
					/>
				);
			})}
		</div>
	);
}

const newArrayItem = (property: AppPropertyDefinition, timeZone: string): JsonValue => {
	const initial = propertyFormDefault(property, timeZone);
	if (initial !== undefined) {
		return initial;
	}
	if (property.type === "object") {
		return {};
	}
	if (property.type === "array" || property.type === "enum-array") {
		return [];
	}
	if (property.type === "boolean") {
		return false;
	}
	return property.type === "string" ? "" : null;
};

const fieldRuns = (fields: readonly SchemaFormField[]) => {
	const runs: [SchemaFormField, ...SchemaFormField[]][] = [];
	for (const field of fields) {
		const run = runs.at(-1);
		if (field.control === "switch" && run?.[0].control === "switch") {
			run.push(field);
		} else {
			runs.push([field]);
		}
	}
	return runs;
};

const arrangedFields = (
	fields: readonly SchemaFormField[],
	{ hidden = [], leading = [] }: Pick<SchemaFormProps, "hidden" | "leading">,
) => {
	const shown = fields.filter(({ key }) => !hidden.includes(key));
	return [
		...leading.flatMap((key) => shown.filter((field) => field.key === key)),
		...shown.filter(({ key }) => !leading.includes(key)),
	];
};

export function SchemaForm(props: SchemaFormProps) {
	const t = useT();
	const insideCard = useInsideCard();
	const root = useRef<HTMLDivElement>(null);
	const mode = props.mode ?? "create";
	return (
		<props.form.Subscribe
			selector={(state) => ({ values: state.values.fields, attempts: state.submissionAttempts })}
		>
			{({ values, attempts }) => {
				const input = schemaFormInput(props.schema, values);
				const localIssues =
					attempts > 0
						? schemaFormIssues(props.schema, values, t, mode, props.form.defaultValues.fields)
						: [];
				const issues = [
					...localIssues,
					...(props.validationIssues ?? []).map((issue) => ({
						path: issue.path.map(String),
						message: t(validationIssueMessage(issue.issue)),
					})),
				];
				const description = describeSchemaFormFields(props.schema, t, values, mode);
				return (
					<div
						ref={root}
						className="flex min-w-0 flex-col gap-5"
						onKeyDown={(event) => {
							if (
								event.key !== "Enter" ||
								!(event.target instanceof HTMLInputElement) ||
								event.target.type === "radio" ||
								event.target.type === "checkbox"
							) {
								return;
							}
							event.preventDefault();
							event.stopPropagation();
							const inputs = [
								...event.currentTarget.querySelectorAll<HTMLInputElement>(
									'input:not(:disabled):not([type="radio"]):not([type="checkbox"])',
								),
							].filter((control) => control.closest("details:not([open])") === null);
							const next = inputs[inputs.indexOf(event.target) + 1];
							if (next) {
								next.focus();
							} else {
								submitForm(props.form);
							}
						}}
					>
						{props.title === undefined ? null : (
							<span className="text-label font-medium text-text-muted">{props.title}</span>
						)}
						<props.form.Field name="fields">
							{(formField) =>
								fieldRuns(arrangedFields(description.fields, props)).map((run) => {
									const nodes = run.map((field) => (
										<SchemaNode
											mode={mode}
											addressable
											input={input}
											key={field.key}
											context={props}
											issues={issues}
											path={[field.key]}
											value={values[field.key]}
											property={field.property}
											onChange={(value) => {
												formField.handleChange({ ...formField.value, [field.key]: value });
												props.onChange();
											}}
										/>
									));
									return run[0].control === "switch" && !insideCard ? (
										<RowGroup key={run[0].key}>{nodes}</RowGroup>
									) : (
										nodes
									);
								})
							}
						</props.form.Field>
						{issues
							.filter((issue) => issue.path.length === 0)
							.map((issue) => (
								<FieldMessage key={issue.message}>{issue.message}</FieldMessage>
							))}
						<FocusInvalid root={root} attempts={attempts} />
					</div>
				);
			}}
		</props.form.Subscribe>
	);
}

function FocusInvalid(props: {
	readonly attempts: number;
	readonly root: RefObject<null | HTMLDivElement>;
}) {
	useLayoutEffect(() => {
		if (props.attempts > 0) {
			const control = props.root.current?.querySelector<HTMLElement>(
				'[data-invalid="true"] input, [data-invalid="true"] button, [data-invalid="true"] select',
			);
			let parent = control?.parentElement;
			while (parent) {
				if (parent instanceof HTMLDetailsElement) {
					parent.open = true;
				}
				parent = parent.parentElement;
			}
			control?.focus();
		}
	}, [props.attempts, props.root]);
	return null;
}

const locatorFields: readonly string[] = ["key", "url", "type"];

function AssetControl(props: NodeProps) {
	const t = useT();
	const { uploadAsset, renderAsset } = props.context;
	if (uploadAsset === undefined || renderAsset === undefined) {
		return <FieldMessage>{t(kernelMessage("ui.schema-form.uploads-unavailable"))}</FieldMessage>;
	}
	const multiple = props.property.type === "array";
	const property = props.property.type === "array" ? props.property.items : props.property;
	let values: readonly JsonValue[] = arrayValue(props.value);
	if (!multiple) {
		values = isJsonValue(props.value) && props.value !== null ? [props.value] : [];
	}
	const assets = values.filter(isAsset);
	const hasMetadata =
		property.type === "object" &&
		Object.keys(property.properties).some((key) => !locatorFields.includes(key));
	const occurrences = new Map<string, number>();
	const metadataRows = (hasMetadata ? assets : []).map((asset, index) => {
		const locator = asset.type === "remote" ? asset.url : `${asset.type}:${asset.key}`;
		const occurrence = occurrences.get(locator) ?? 0;
		occurrences.set(locator, occurrence + 1);
		return { index, value: values[index], key: `${locator}:${occurrence}` };
	});
	const setValues = (next: readonly JsonValue[]) =>
		props.onChange(multiple ? next : (next[0] ?? null));
	return (
		<div className="flex min-w-0 flex-col gap-3">
			<SchemaAssetField
				value={assets}
				replace={!multiple}
				uploadAsset={uploadAsset}
				renderAsset={renderAsset}
				pickFile={pickBrowserMediaFile}
				onReorder={props.context.onReorder}
				label={formatDisplayText(t, props.property.label)}
				maximum={props.property.type === "array" ? props.property.validation?.maxItems : 1}
				onChange={(next) => {
					setValues(
						next.map((asset) => {
							const retained = values.find(
								(value) => isAsset(value) && JSON.stringify(asset) === JSON.stringify(value),
							);
							if (retained !== undefined) {
								return retained;
							}
							const metadata = multiple
								? {}
								: Object.fromEntries(
										Object.entries(objectValue(values[0])).filter(
											([key]) => !locatorFields.includes(key),
										),
									);
							return { ...metadata, ...asset };
						}),
					);
				}}
			/>
			{metadataRows.map(({ key, value, index }) => (
				<ObjectControl
					{...props}
					key={key}
					value={value}
					item={undefined}
					property={property}
					excluded={locatorFields}
					addressable={multiple ? false : props.addressable}
					path={multiple ? [...props.path, String(index)] : props.path}
					onChange={(next) =>
						setValues(
							values.map((current, position) => (position === index ? (next ?? null) : current)),
						)
					}
				/>
			))}
		</div>
	);
}

function ArrayControl(props: NodeProps) {
	const t = useT();
	const values = arrayValue(props.value);
	const [rowState, setRowState] = useState<{
		readonly next: number;
		readonly ids: readonly number[];
	}>({ next: 0, ids: [] });
	let rows = rowState;
	if (rows.ids.length !== values.length) {
		const ids = rows.ids.slice(0, values.length);
		let next = rows.next;
		while (ids.length < values.length) {
			ids.push(next++);
		}
		rows = { ids, next };
		setRowState(rows);
	}
	const ids = rows.ids;
	if (props.property.type !== "array") {
		return null;
	}
	const item = props.property.items;
	const move = (index: number, destination: number) => {
		const reorder = <T,>(items: readonly T[]) => {
			const next = [...items];
			const [entry] = next.splice(index, 1);
			if (entry !== undefined) {
				next.splice(destination, 0, entry);
			}
			return next;
		};
		setRowState({ ...rows, ids: reorder(ids) });
		props.onChange(reorder(values));
		props.context.onReorder?.();
	};
	return (
		<div className="flex min-w-0 flex-col gap-2">
			{props.mode === "edit" && hasPropertySecrets(props.property) ? (
				<span className="text-label text-text-muted">
					{t(kernelMessage("ui.schema-form.secret-list-hint"))}
				</span>
			) : null}
			{values.map((value, index) => (
				<SchemaNode
					{...props}
					value={value}
					mode="create"
					key={ids[index]}
					addressable={false}
					path={[...props.path, String(index)]}
					onChange={(next) =>
						props.onChange(
							values.map((current, position) => (position === index ? (next ?? null) : current)),
						)
					}
					property={{
						...item,
						label: t(
							kernelMessage("ui.schema-form.list-item", {
								position: index + 1,
								label: props.property.label,
							}),
						),
					}}
					item={{
						index,
						actions: (
							<div className="flex shrink-0 items-center">
								{values.length > 1 ? (
									<>
										<IconButton
											size="sm"
											disabled={index === 0}
											onClick={() => move(index, index - 1)}
											label={t(
												kernelMessage("ui.schema-form.move-item-up", {
													position: index + 1,
													label: props.property.label,
												}),
											)}
										>
											<AppIcon name="chevron-up" />
										</IconButton>
										<IconButton
											size="sm"
											disabled={index === values.length - 1}
											onClick={() => move(index, index + 1)}
											label={t(
												kernelMessage("ui.schema-form.move-item-down", {
													position: index + 1,
													label: props.property.label,
												}),
											)}
										>
											<AppIcon name="chevron-down" />
										</IconButton>
									</>
								) : null}
								<IconButton
									size="sm"
									tone="danger"
									label={t(
										kernelMessage("ui.schema-form.remove-item", {
											position: index + 1,
											label: props.property.label,
										}),
									)}
									onClick={() => {
										setRowState({ ...rows, ids: ids.filter((_, position) => position !== index) });
										props.onChange(values.filter((_, position) => position !== index));
									}}
								>
									<AppIcon size="sm" name="trash-2" />
								</IconButton>
							</div>
						),
					}}
				/>
			))}
			<Button
				size="sm"
				variant="secondary"
				className="self-start"
				aria-label={t(kernelMessage("ui.schema-form.add-item-to", { label: props.property.label }))}
				disabled={
					props.property.validation?.maxItems !== undefined &&
					values.length >= props.property.validation.maxItems
				}
				onClick={() => {
					props.onChange([
						...values,
						newArrayItem(item, props.context.timeZone ?? deviceTimeZone()),
					]);
				}}
			>
				{t(kernelMessage("ui.schema-form.add-item"))}
			</Button>
		</div>
	);
}

function NodeControl(props: NodeProps) {
	const t = useT();
	const formatters = useFormatters();
	const { context, property } = props;
	const field = describeSchemaFormField(props.path.at(-1) ?? "", property, props.mode, t);
	const value = textValue(props.value);
	const { choices } = field;
	if (
		(property.type === "enum" || property.type === "enum-array") &&
		property.choices.kind === "dynamic"
	) {
		return <FieldMessage>{t(kernelMessage("ui.schema-form.choices-unresolved"))}</FieldMessage>;
	}
	switch (field.control) {
		case "list":
			return <ArrayControl {...props} />;
		case "file":
			return (
				<SchemaFileField
					label={field.label}
					onChange={props.onChange}
					uploadFile={context.uploadFile}
					pickFile={pickBrowserUploadFile}
					value={value === "" ? undefined : value}
					allowedFileExtensions={field.allowedFileExtensions ?? []}
				/>
			);
		case "text": {
			const numeric = property.type === "number" || property.type === "integer";
			const timeZone = context.timeZone ?? deviceTimeZone();
			if (field.format === "datetime") {
				const wallTime = objectValue(props.value).wallTime;
				return (
					<DateTimeControl
						timeZone={timeZone}
						label={field.label}
						onChange={props.onChange}
						original={value === "" ? undefined : value}
						value={
							typeof wallTime === "string"
								? wallTime
								: toDateTimeInput(value, timeZone, "millisecond")
						}
					/>
				);
			}
			if (field.format === "multiline" && !property.secret) {
				return (
					<TextArea
						rows={4}
						value={value}
						density="compact"
						aria-label={field.label}
						onChange={(event) => props.onChange(event.currentTarget.value)}
					/>
				);
			}
			let inputType = "text";
			if (property.secret) {
				inputType = "password";
			} else if (field.format !== undefined) {
				inputType = field.format;
			}
			if (numeric) {
				return (
					<NumberControl
						value={value}
						label={field.label}
						onChange={props.onChange}
						secret={property.secret === true}
						whole={property.type === "integer"}
					/>
				);
			}
			return (
				<TextField
					value={value}
					type={inputType}
					density="compact"
					aria-label={field.label}
					autoComplete={property.secret ? "off" : undefined}
					onChange={(event) => {
						const text = event.currentTarget.value;
						if (field.format === "date") {
							props.onChange(text === "" ? null : text);
						} else {
							props.onChange(text);
						}
					}}
				/>
			);
		}
		case "asset":
		case "assets":
			return <AssetControl {...props} />;
		case "chips":
			return (
				<ChipRadioGroup
					value={value}
					overflow="wrap"
					label={field.label}
					onChange={props.onChange}
					options={schemaChoiceOptions(choices, t, formatters)}
				/>
			);
		case "object":
			return <ObjectControl {...props} />;
		case "switch":
			return (
				<SwitchRow title={field.label} onChange={props.onChange} checked={props.value === true} />
			);
		case "select":
			return (
				<Select
					searchable
					value={value}
					label={field.label}
					onChange={props.onChange}
					choices={schemaChoiceOptions(choices, t, formatters)}
				/>
			);
		case "timezone": {
			const zones = Intl.supportedValuesOf("timeZone");
			return (
				<Select
					searchable
					value={value}
					label={field.label}
					onChange={props.onChange}
					choices={(value === "" || zones.includes(value) ? zones : [value, ...zones]).map(
						(zone) => ({ value: zone, label: formatDisplayText(t, zone) }),
					)}
				/>
			);
		}
		case "suggested": {
			const list = property.type === "array";
			const single = value === "" ? [] : [value];
			return (
				<TagInput
					aria-label={field.label}
					suggestions={field.suggestions}
					maxItems={list ? property.validation?.maxItems : 1}
					onChange={(values) => props.onChange(list ? [...values] : (values[0] ?? ""))}
					values={
						list
							? arrayValue(props.value).filter((item): item is string => typeof item === "string")
							: single
					}
				/>
			);
		}
		case "segmented":
			return (
				<SegmentedControl
					value={value}
					label={field.label}
					onChange={props.onChange}
					options={schemaChoiceOptions(choices, t, formatters).map((option) =>
						Object.assign(option, { content: option.label }),
					)}
				/>
			);
		case "multi-select":
			return (
				<MultiSelect
					label={field.label}
					onChange={props.onChange}
					choices={schemaChoiceOptions(choices, t, formatters)}
					selected={arrayValue(props.value).filter(
						(item): item is string => typeof item === "string",
					)}
				/>
			);
		case "oauth-connection":
			return context.connectOAuth === undefined || field.oauthProvider === undefined ? (
				<FieldMessage>{t(kernelMessage("ui.schema-form.oauth-unavailable"))}</FieldMessage>
			) : (
				<SchemaOAuthField
					label={field.label}
					onChange={props.onChange}
					field={props.path[0] ?? ""}
					provider={field.oauthProvider}
					connect={context.connectOAuth}
					value={value === "" ? undefined : value}
					disabledReason={context.oauthDisabledReason}
				/>
			);
	}
	return null;
}

function SchemaNode(props: NodeProps) {
	const t = useT();
	const id = useId();
	const { value, property } = props;
	if (
		isFixedEnumProperty(property) ||
		(props.addressable && isPropertySchemaPathHidden(props.context.schema, props.path, props.input))
	) {
		return null;
	}
	const required = props.addressable
		? isPropertySchemaPathEffectivelyRequired(props.context.schema, props.path, props.input)
		: property.validation?.required === true;
	const readOnly = props.mode === "edit" && property.immutable === true;
	const hasHelp = props.item === undefined && property.hint !== undefined;
	const absentObject =
		property.type === "object" &&
		!property.validation?.asset &&
		(value === undefined || value === null);
	const issue = props.issues.find((candidate) => {
		if (samePath(candidate.path, props.path)) {
			return true;
		}
		if (!props.path.every((segment, index) => candidate.path[index] === segment)) {
			return false;
		}
		return (
			absentObject ||
			(property.type === "object" &&
				!Object.hasOwn(property.properties, candidate.path[props.path.length] ?? ""))
		);
	});
	const field = describeSchemaFormField(props.path.at(-1) ?? "", property, props.mode, t);
	const control = field.control;
	const label =
		required && control !== "switch"
			? t(kernelMessage("ui.schema-form.required-label", { label: property.label }))
			: field.label;
	const clearable =
		props.item === undefined &&
		!required &&
		value !== undefined &&
		value !== null &&
		clearableControls.has(control);
	const fieldset = (
		<fieldset
			disabled={readOnly}
			className="m-0 flex min-w-0 flex-col border-0 p-0 disabled:opacity-60"
			aria-describedby={
				[issue ? `${id}-error` : undefined, hasHelp ? `${id}-help` : undefined]
					.filter((describedBy) => describedBy !== undefined)
					.join(" ") || undefined
			}
		>
			{absentObject ? (
				<Button
					size="sm"
					variant="secondary"
					className="self-start"
					aria-label={t(kernelMessage("ui.schema-form.add-object", { label: property.label }))}
					onClick={() => {
						props.onChange(
							Object.fromEntries(
								Object.entries(
									initialSchemaFormValues({ fields: property.properties }, props.context.timeZone),
								).filter((entry): entry is [string, JsonValue] => entry[1] !== undefined),
							),
						);
					}}
				>
					{t(kernelMessage("common.action.add"))}
				</Button>
			) : (
				<NodeControl {...props} />
			)}
		</fieldset>
	);
	const error = issue ? <FieldMessage id={`${id}-error`}>{issue.message}</FieldMessage> : null;
	if (props.item !== undefined) {
		const card = control === "object" && !absentObject;
		return (
			<div
				role={card ? "group" : undefined}
				className="flex min-w-0 flex-col gap-1.5"
				aria-label={card ? field.label : undefined}
				data-invalid={issue !== undefined ? "true" : undefined}
			>
				{card ? (
					fieldset
				) : (
					<div className="flex min-w-0 items-start gap-1">
						<div className="min-w-0 flex-1">{fieldset}</div>
						{props.item.actions}
					</div>
				)}
				{error}
			</div>
		);
	}
	const clear = clearable ? (
		<IconButton
			size="sm"
			className="-my-1.5 text-text-muted"
			onClick={() => props.onChange(null)}
			label={t(kernelMessage("ui.multi-select.clear-field", { label: property.label }))}
		>
			<AppIcon name="x" size="sm" />
		</IconButton>
	) : null;
	const noted =
		hasHelp ||
		readOnly ||
		(props.mode === "edit" && property.secret === true) ||
		property.type === "datetime";
	const notes = (
		<>
			{hasHelp ? (
				<span id={`${id}-help`} className="text-label text-text-muted">
					{field.hint}
				</span>
			) : null}
			{readOnly ? (
				<span className="text-label text-text-muted">
					{t(kernelMessage("ui.schema-form.immutable"))}
				</span>
			) : null}
			{props.mode === "edit" && property.secret ? (
				<span className="text-label text-text-muted">
					{t(kernelMessage("ui.schema-form.secret-keep"))}
				</span>
			) : null}
			{property.type === "datetime" ? (
				<span className="text-label text-text-muted">
					{t(
						kernelMessage("ui.schema-form.time-zone", {
							zone: props.context.timeZone ?? deviceTimeZone(),
						}),
					)}
				</span>
			) : null}
		</>
	);
	const grouped = property.type === "object" || property.type === "array";
	return (
		<div
			role={grouped ? "group" : undefined}
			className="flex min-w-0 flex-col gap-1.5"
			aria-labelledby={grouped ? `${id}-label` : undefined}
			data-invalid={issue !== undefined ? "true" : undefined}
		>
			{control === "switch" ? (
				<SwitchRow
					title={label}
					disabled={readOnly}
					checked={value === true}
					onChange={props.onChange}
					description={
						noted || error !== null ? (
							<span className="flex flex-col gap-0.5">
								{notes}
								{error}
							</span>
						) : undefined
					}
				/>
			) : (
				<>
					<div className="flex min-w-0 items-center justify-between gap-2">
						<span id={`${id}-label`} className="text-label font-medium text-text">
							{label}
						</span>
						{clear}
					</div>
					{grouped ? notes : null}
					{fieldset}
					{grouped ? null : notes}
					{error}
				</>
			)}
		</div>
	);
}
