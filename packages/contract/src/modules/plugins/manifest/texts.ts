import type { Message } from "@ryot-io/i18n/message";

import { propertySchemaTexts } from "../../../schema/property-schema";
import { authoredBrowseFieldTexts } from "../../filters/browse";
import { authoredSavedViewTexts } from "../../saved-views/schemas";
import type { AuthoredPluginManifest, PluginManifest } from "../manifest";
import type { AuthoredPropertySchema, AuthoredSchemaText, ManifestText } from "../manifest-text";
import { CLIENT_SECTION_SLOTS } from "./client";

/** A built manifest, whose derived entries and provider search options carry display text too. */
export type ManifestTextSource = ManifestTextFields & {
	readonly operations?: PluginManifest["operations"];
	readonly entitySchemas: AuthoredPluginManifest["entitySchemas"];
};

/** A kernel message embedded by a kernel-provided PropertySchema building block. */
type ManifestKernelMessageUse = { readonly path: string; readonly message: Message };

type ManifestTextFields = Omit<PluginManifest, "operations" | "ryotRelease" | "entitySchemas">;

/** A manifest text and the argument names its message must declare exactly, none when absent. */
type ManifestTextUse = {
	readonly path: string;
	readonly text: ManifestText;
	readonly arguments?: ReadonlyArray<string>;
};

type AuthoredTextUse = {
	readonly path: string;
	readonly text: AuthoredSchemaText;
	readonly arguments?: ReadonlyArray<string>;
};

const schemaTexts = (path: string, schema: undefined | AuthoredPropertySchema) =>
	schema === undefined
		? []
		: propertySchemaTexts(schema).map((use) => ({ text: use.text, path: `${path}.${use.path}` }));

function* startingPointTexts(
	points: ManifestTextSource["startingPoints"],
): Generator<AuthoredTextUse> {
	for (const [slug, point] of Object.entries(points ?? {})) {
		const path = `startingPoints.${slug}`;
		yield { text: point.title, path: `${path}.title` };
		yield { text: point.description, path: `${path}.description` };
		for (const [index, { heading }] of point.sections.entries()) {
			if (heading !== undefined) {
				yield { text: heading, path: `${path}.sections.${index}.heading` };
			}
		}
	}
}

function* publishedQueryTexts(queries: ManifestTextSource["queries"]): Generator<AuthoredTextUse> {
	for (const [name, query] of Object.entries(queries ?? {})) {
		if (query.kind !== "document" || !query.publishing) {
			continue;
		}
		const { publishing } = query;
		const path = `queries.${name}.publishing`;
		yield { path: `${path}.label`, text: publishing.label };
		if (publishing.kind === "part") {
			continue;
		}
		if (publishing.kind === "totals") {
			for (const { key, label } of publishing.measures) {
				yield { text: label, path: `${path}.measures.${key}.label` };
			}
		}
		for (const [key, { label, choices }] of Object.entries(publishing.offered ?? {})) {
			yield { text: label, path: `${path}.offered.${key}.label` };
			for (const choice of choices) {
				yield { text: choice.label, path: `${path}.offered.${key}.choices.${choice.value}` };
			}
		}
	}
}

/** Every display text of a manifest with its path, so builds and ingestion can check catalog keys. */
const manifestTextUses = (manifest: ManifestTextSource): ReadonlyArray<AuthoredTextUse> => [
	{ path: "metadata.name", text: manifest.metadata.name },
	...schemaTexts("configSchema", manifest.configSchema),
	...schemaTexts("userSettingsSchema", manifest.userSettingsSchema),
	{ path: "metadata.description", text: manifest.metadata.description },
	...manifest.entitySchemas.flatMap((entitySchema) => [
		...(entitySchema.library?.bulkActions ?? []).flatMap(({ key, label, warning }) => {
			const path = `entitySchemas.${entitySchema.slug}.library.bulkActions.${key}`;
			const uses = [{ text: label, path: `${path}.label` }];
			return warning ? uses.concat({ text: warning, path: `${path}.warning` }) : uses;
		}),
		...(entitySchema.library?.entryActions ?? []).map(({ label }, index) => ({
			text: label,
			path: `entitySchemas.${entitySchema.slug}.library.entryActions.${index}.label`,
		})),
		...(entitySchema.restriction
			? [
					{
						text: entitySchema.restriction.label,
						path: `entitySchemas.${entitySchema.slug}.restriction.label`,
					},
				]
			: []),
		...(entitySchema.editor?.createTitle
			? [
					{
						text: entitySchema.editor.createTitle,
						path: `entitySchemas.${entitySchema.slug}.editor.createTitle`,
					},
				]
			: []),
		...(entitySchema.editor?.relationships ?? []).flatMap(({ name, slug }) =>
			name
				? [
						{
							text: name,
							path: `entitySchemas.${entitySchema.slug}.editor.relationships.${slug}.name`,
						},
					]
				: [],
		),
		{ text: entitySchema.name, path: `entitySchemas.${entitySchema.slug}.name` },
		...schemaTexts(
			`entitySchemas.${entitySchema.slug}.propertiesSchema`,
			entitySchema.propertiesSchema,
		),
		...entitySchema.eventSchemas.flatMap((eventSchema) => {
			const path = `entitySchemas.${entitySchema.slug}.eventSchemas.${eventSchema.slug}`;
			return [
				{ path: `${path}.name`, text: eventSchema.name },
				...(eventSchema.history?.totalName === undefined
					? []
					: [{ path: `${path}.history.totalName`, text: eventSchema.history.totalName }]),
				...(eventSchema.history?.together === undefined
					? []
					: [
							{
								arguments: ["count"],
								path: `${path}.history.together.text`,
								text: eventSchema.history.together.text,
							},
						]),
				...(eventSchema.history?.sentences ?? []).map(({ text, params }, index) => ({
					text,
					arguments: Object.keys(params),
					path: `${path}.history.sentences.${index}.text`,
				})),
				...schemaTexts(`${path}.propertiesSchema`, eventSchema.propertiesSchema),
				...schemaTexts(
					`${path}.projection.propertiesSchema`,
					eventSchema.projection?.propertiesSchema,
				),
			];
		}),
		...(entitySchema.browse?.fields ?? []).flatMap((field) =>
			authoredBrowseFieldTexts(field).map(({ path, text }) => ({
				text,
				path: `entitySchemas.${entitySchema.slug}.browse.fields.${field.key}.${path}`,
			})),
		),
	]),
	...manifest.relationshipSchemas.flatMap(({ slug, name, projection, propertiesSchema }) => [
		{ text: name, path: `relationshipSchemas.${slug}.name` },
		...schemaTexts(`relationshipSchemas.${slug}.propertiesSchema`, propertiesSchema),
		...schemaTexts(
			`relationshipSchemas.${slug}.projection.propertiesSchema`,
			projection?.propertiesSchema,
		),
	]),
	...manifest.signalSchemas.flatMap(({ slug, name, propertiesSchema }) => [
		{ text: name, path: `signalSchemas.${slug}.name` },
		...schemaTexts(`signalSchemas.${slug}.propertiesSchema`, propertiesSchema),
	]),
	...manifest.scripts.flatMap((script) =>
		script.kind === "provider"
			? schemaTexts(`scripts.${script.slug}.searchOptionsSchema`, script.searchOptionsSchema)
			: [],
	),
	...manifest.savedViews.flatMap((view) => [
		{ text: view.name, path: `savedViews.${view.slug}.name` },
		...authoredSavedViewTexts(view).map(({ path, text }) => ({
			text,
			path: `savedViews.${view.slug}.${path}`,
		})),
		...schemaTexts(`savedViews.${view.slug}.dataSources.parameters`, view.dataSources?.parameters),
	]),
	...Object.entries(manifest.queries ?? {}).flatMap(([name, query]) =>
		query.kind === "document"
			? schemaTexts(`queries.${name}.document.parameters`, query.document.parameters)
			: schemaTexts(`queries.${name}.parameters`, query.parameters),
	),
	...publishedQueryTexts(manifest.queries),
	...startingPointTexts(manifest.startingPoints),
	...(manifest.operations ?? []).flatMap((operation) =>
		operation.numericAction
			? [
					{
						text: operation.numericAction.title,
						path: `operations.${operation.slug}.numericAction.title`,
					},
				]
			: [],
	),
	...(manifest.calendarSources ?? []).map(({ slug, name }) => ({
		text: name,
		path: `calendarSources.${slug}.name`,
	})),
	...(manifest.calendarSources ?? []).flatMap(({ slug, caption }) =>
		caption === undefined
			? []
			: [
					{
						text: caption.text,
						arguments: Object.keys(caption.params),
						path: `calendarSources.${slug}.caption.text`,
					},
				],
	),
	...(manifest.calendarSources ?? []).flatMap(({ slug, together }) =>
		together === undefined
			? []
			: [
					{
						text: together.text,
						arguments: ["count"],
						path: `calendarSources.${slug}.together.text`,
					},
				],
	),
	...manifest.providers.map(({ slug, name }) => ({ text: name, path: `providers.${slug}.name` })),
	...manifest.integrationProviders.flatMap(({ slug, name, description, settingsSchema }) => [
		{ text: name, path: `integrationProviders.${slug}.name` },
		{ text: description, path: `integrationProviders.${slug}.description` },
		...schemaTexts(`integrationProviders.${slug}.settingsSchema`, settingsSchema),
	]),
	...(manifest.oauthProviders ?? []).map(({ slug, name }) => ({
		text: name,
		path: `oauthProviders.${slug}.name`,
	})),
	...manifest.importSources.flatMap(({ slug, name, exportHelp, inputSchema, description }) => [
		{ text: name, path: `importSources.${slug}.name` },
		{ text: description, path: `importSources.${slug}.description` },
		...schemaTexts(`importSources.${slug}.inputSchema`, inputSchema),
		...(exportHelp?.steps ?? []).map((text, index) => ({
			text,
			path: `importSources.${slug}.exportHelp.steps.${index}`,
		})),
	]),
	...Object.entries(manifest.client?.exports ?? {}).flatMap(([name, entry]) =>
		entry.kind === "page"
			? schemaTexts(`client.exports.${name}.settingsSchema`, entry.settingsSchema)
			: [],
	),
	...Object.entries(manifest.client?.collectionPages ?? {}).map(([slug, { label }]) => ({
		text: label,
		path: `client.collectionPages.${slug}.label`,
	})),
	...Object.values(CLIENT_SECTION_SLOTS).flatMap(({ field }) =>
		Object.entries(manifest.client?.[field] ?? {}).map(([slug, { name }]) => ({
			text: name,
			path: `client.${field}.${slug}.name`,
		})),
	),
	...Object.entries(manifest.client?.gettingStarted ?? {}).flatMap(([slug, { title, action }]) => [
		{ text: title, path: `client.gettingStarted.${slug}.title` },
		{ text: action, path: `client.gettingStarted.${slug}.action` },
	]),
	...(manifest.client?.assistantStarters ?? []).map((text, index) => ({
		text,
		path: `client.assistantStarters.${index}`,
	})),
];

export const manifestTexts = (manifest: ManifestTextSource): ReadonlyArray<ManifestTextUse> =>
	manifestTextUses(manifest).flatMap((use) =>
		"namespace" in use.text ? [] : [{ ...use, text: use.text }],
	);

export const manifestKernelMessages = (
	manifest: ManifestTextSource,
): ReadonlyArray<ManifestKernelMessageUse> =>
	manifestTextUses(manifest).flatMap(({ path, text }) =>
		"namespace" in text ? [{ path, message: text }] : [],
	);
