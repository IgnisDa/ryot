import { Collapsible } from "@base-ui/react/collapsible";
import { isJsonObject, type JsonValue } from "@ryot-io/contract/schema/json";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { stableStringify } from "@ryot-io/ts-utils/json";
import clsx from "clsx";
import type { ReactNode } from "react";

import { Disclosure, disclosurePanelClassName, DisclosureTrigger } from "./disclosure";

type JsonSchema = Readonly<Record<string, JsonValue>>;
const isJsonArray = (value: JsonValue | undefined): value is readonly JsonValue[] =>
	Array.isArray(value);

const valueType = (value: JsonValue) => {
	if (value === null) {
		return "null";
	}
	if (Array.isArray(value)) {
		return "array";
	}
	if (typeof value === "number") {
		return Number.isInteger(value) ? "integer" : "number";
	}
	return typeof value;
};

const matchesType = (schema: JsonSchema, value: JsonValue) => {
	const type = valueType(value);
	const declared = schema["type"];
	if (declared === undefined) {
		return true;
	}
	const types = isJsonArray(declared) ? declared : [declared];
	return types.includes(type) || (type === "integer" && types.includes("number"));
};

const resolve = (schema: JsonValue | undefined, root: JsonSchema, value: JsonValue): JsonSchema => {
	if (!isJsonObject(schema)) {
		return {};
	}
	const reference = schema["$ref"];
	const definitions = root["$defs"];
	if (
		typeof reference === "string" &&
		reference.startsWith("#/$defs/") &&
		isJsonObject(definitions)
	) {
		return resolve(definitions[reference.slice("#/$defs/".length)], root, value);
	}
	const branches = schema["anyOf"] ?? schema["oneOf"];
	if (isJsonArray(branches)) {
		const resolved = branches.map((branch) => resolve(branch, root, value));
		return resolved.find((branch) => matchesType(branch, value)) ?? {};
	}
	return schema;
};

const OPEN_DEPTH = 2;

const titledFields = (
	schema: JsonSchema,
	root: JsonSchema,
	value: Readonly<Record<string, JsonValue>>,
) => {
	const properties = isJsonObject(schema["properties"]) ? schema["properties"] : {};
	return Object.keys(properties).flatMap((key) => {
		const child = value[key];
		if (child === undefined) {
			return [];
		}
		const childSchema = resolve(properties[key], root, child);
		const title = childSchema["title"];
		return typeof title === "string" && title !== ""
			? [{ key, child, label: title, schema: childSchema }]
			: [];
	});
};

const isComposite = (value: JsonValue) =>
	(isJsonArray(value) && value.some((item) => item !== null && typeof item === "object")) ||
	(isJsonObject(value) && Object.keys(value).length > 0);

const countMessage = (value: JsonValue, schema: JsonSchema, root: JsonSchema) =>
	isJsonArray(value)
		? kernelMessage("ui.json-values.count", { kind: "items", count: value.length })
		: kernelMessage("ui.json-values.count", {
				kind: "fields",
				count: isJsonObject(value) ? titledFields(schema, root, value).length : 0,
			});

type ValueProps = {
	readonly depth: number;
	readonly value: JsonValue;
	readonly root: JsonSchema;
	readonly schema: JsonSchema;
};

/** Renders only fields whose schema has a `title`; untitled fields have no readable label. */
export function JsonSchemaValues(props: {
	readonly value: JsonValue;
	readonly schema: JsonSchema;
	readonly className?: string;
}) {
	const schema = resolve(props.schema, props.schema, props.value);
	if (isJsonObject(props.value) && titledFields(schema, props.schema, props.value).length === 0) {
		return null;
	}
	return (
		<div className={clsx("min-w-0 text-body", props.className)}>
			<Value depth={0} schema={schema} root={props.schema} value={props.value} />
		</div>
	);
}

function Group(props: ValueProps & { readonly label: string; readonly term: boolean }) {
	const t = useT();
	const Header = props.term ? "dt" : "div";
	const Body = props.term ? "dd" : "div";
	return (
		<Disclosure defaultOpen={props.depth <= OPEN_DEPTH} className="col-span-2 grid min-w-0 gap-1.5">
			<Header>
				<DisclosureTrigger
					variant="inline"
					className="max-w-full gap-1 rounded-sm text-text-muted hover:text-text"
				>
					<span className="min-w-0 break-words">{props.label}</span>{" "}
					<span className="shrink-0 text-label">
						{t(countMessage(props.value, props.schema, props.root))}
					</span>
				</DisclosureTrigger>
			</Header>
			<Collapsible.Panel
				className={disclosurePanelClassName}
				render={<Body className="ml-1.5 border-l border-border pl-3" />}
			>
				<Value root={props.root} depth={props.depth} value={props.value} schema={props.schema} />
			</Collapsible.Panel>
		</Disclosure>
	);
}

function Value(props: ValueProps): ReactNode {
	const t = useT();
	const formatters = useFormatters();
	const { root, depth, value, schema } = props;
	const none = t(kernelMessage("common.value.none"));
	if (value === null) {
		return <span className="text-text-muted">{none}</span>;
	}
	if (typeof value === "boolean") {
		return t(kernelMessage(value ? "common.value.yes" : "common.value.no"));
	}
	if (typeof value === "number" || typeof value === "string") {
		return <span className="break-words whitespace-pre-wrap">{String(value)}</span>;
	}
	if (!isJsonObject(value)) {
		if (value.length === 0) {
			return <span className="text-text-muted">{none}</span>;
		}
		const items = resolve(schema["items"], root, value[0] ?? null);
		if (value.every((item) => item === null || typeof item !== "object")) {
			return formatters.list().format(value.map((item) => (item === null ? none : String(item))));
		}
		const occurrences = new Map<string, number>();
		const keyed = value.map((item) => {
			const base = stableStringify(item);
			const occurrence = occurrences.get(base) ?? 0;
			occurrences.set(base, occurrence + 1);
			return { item, key: `${base}#${occurrence}` };
		});
		return (
			<ol className="grid gap-1.5">
				{keyed.map(({ key, item }, index) => (
					<li key={key} className="min-w-0">
						{isComposite(item) ? (
							<Group
								root={root}
								term={false}
								value={item}
								depth={depth + 1}
								schema={resolve(items, root, item)}
								label={t(kernelMessage("ui.json-values.item", { position: index + 1 }))}
							/>
						) : (
							<Value
								root={root}
								value={item}
								depth={depth + 1}
								schema={resolve(items, root, item)}
							/>
						)}
					</li>
				))}
			</ol>
		);
	}
	const fields = titledFields(schema, root, value);
	if (fields.length === 0) {
		return <span className="text-text-muted">{none}</span>;
	}
	return (
		<dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5">
			{fields.map(({ key, child, label, schema: childSchema }) => {
				return isComposite(child) ? (
					<Group
						term
						key={key}
						root={root}
						label={label}
						value={child}
						depth={depth + 1}
						schema={childSchema}
					/>
				) : (
					<div key={key} className="contents">
						<dt className="text-text-muted">{label}</dt>
						<dd className="min-w-0 font-medium">
							<Value root={root} value={child} depth={depth + 1} schema={childSchema} />
						</dd>
					</div>
				);
			})}
		</dl>
	);
}
