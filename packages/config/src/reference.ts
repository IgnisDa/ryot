import type { PluginMetadata } from "@ryot-io/contract/modules/plugins/manifest/metadata";
import { pluginConfigEnvironmentKey } from "@ryot-io/contract/modules/plugins/plugin-config";
import {
	isAppPropertyRequired,
	type PropertySchema,
	type PropertySchemaFields,
} from "@ryot-io/contract/schema/property-schema";

import type { ConfigDefinition, ConfigEnvironmentKeyResolver, ConfigNode } from "./index";

export type ConfigReferenceSection = {
	readonly title: string;
	readonly depth: number;
	readonly entries: ReadonlyArray<ConfigReferenceEntry>;
};

/** Plugin schemas arrive with their labels rendered. */
type ConfigReferencePlugin = Pick<PluginMetadata, "packageId"> & {
	readonly name: string;
	readonly schema: ConfigDefinition | PropertySchema<string>;
};

type ConfigReferenceEntry = {
	readonly key: string;
	readonly label: string;
	readonly secret: boolean;
	readonly variable: string;
	readonly required: boolean;
	readonly description: string;
	readonly defaultValue?: string;
};

const isDefinition = (
	value: ConfigDefinition | PropertySchema<string>,
): value is ConfigDefinition => "schema" in value && "fields" in value;

const fieldHidden = (definition: undefined | ConfigDefinition, path: ReadonlyArray<string>) => {
	let fields = definition?.fields;
	let node: undefined | ConfigNode;
	for (const segment of path) {
		node = fields?.[segment];
		fields = node?.kind === "group" ? node.fields : undefined;
	}
	return node?.kind === "field" && node.hidden;
};

const formatDefaultValue = (value: unknown) =>
	typeof value === "string" || typeof value === "number" || typeof value === "boolean"
		? String(value)
		: JSON.stringify(value);

const toEntry = (
	key: string,
	variable: string,
	field: PropertySchemaFields<string>[string],
): ConfigReferenceEntry => ({
	key,
	variable,
	label: field.label,
	secret: field.secret === true,
	description: field.description,
	required: isAppPropertyRequired(field),
	...(field.defaultValue === undefined
		? {}
		: { defaultValue: formatDefaultValue(field.defaultValue) }),
});

const collectSections = (
	title: string,
	schema: PropertySchemaFields<string>,
	definition: undefined | ConfigDefinition,
	resolveEnvKey: ConfigEnvironmentKeyResolver,
	sections: ConfigReferenceSection[],
	path: ReadonlyArray<string>,
	depth: number,
) => {
	const entries = Object.entries(schema)
		.filter(([key, field]) => field.type !== "object" && !fieldHidden(definition, [...path, key]))
		.map(([key, field]) => {
			const fieldPath = [...path, key];
			return toEntry(fieldPath.join("."), resolveEnvKey(fieldPath, field), field);
		});
	if (entries.length > 0) {
		sections.push({ title, depth, entries });
	}
	for (const [key, field] of Object.entries(schema)) {
		if (field.type === "object") {
			collectSections(
				field.description,
				field.properties,
				definition,
				resolveEnvKey,
				sections,
				[...path, key],
				depth + 1,
			);
		}
	}
};

export const buildConfigReference = (
	core: ConfigDefinition,
	plugins: ReadonlyArray<ConfigReferencePlugin>,
) => {
	const sections: ConfigReferenceSection[] = [];
	collectSections(
		core.description,
		core.schema.fields,
		core,
		(path) => {
			let fields = core.fields;
			let node: undefined | ConfigNode;
			for (const segment of path) {
				node = fields[segment];
				fields = node?.kind === "group" ? node.fields : {};
			}
			return node?.kind === "field" ? (node.envKey ?? "") : "";
		},
		sections,
		[],
		0,
	);
	for (const plugin of plugins) {
		const definition = isDefinition(plugin.schema) ? plugin.schema : undefined;
		const schema = isDefinition(plugin.schema) ? plugin.schema.schema : plugin.schema;
		const entries = Object.entries(schema.fields)
			.filter(([key]) => !fieldHidden(definition, [key]))
			.map(([key, field]) =>
				toEntry(
					`${plugin.packageId}.${key}`,
					pluginConfigEnvironmentKey(plugin.packageId, key),
					field,
				),
			);
		if (entries.length > 0) {
			sections.push({ entries, depth: 0, title: `${plugin.name} plugin` });
		}
	}
	return sections;
};
