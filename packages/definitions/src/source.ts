import type {
	AuthoredProviderLibraryMembership,
	ProviderLibraryMembership,
} from "@ryot-io/contract/modules/entity-providers/schemas";
import {
	type AuthoredEntitySchemaBrowse,
	type EntitySchemaBrowse,
	resolveBrowseField,
} from "@ryot-io/contract/modules/filters/browse";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	type ManifestText,
	stampPropertySchema,
} from "@ryot-io/contract/modules/plugins/manifest-text";
import type {
	EntityEditorDeclaration,
	PluginEntityEditor,
} from "@ryot-io/contract/modules/plugins/manifest/entity-schemas";
import type { PluginProjection } from "@ryot-io/contract/modules/plugins/manifest/projections";
import { providerOperationScriptSlug } from "@ryot-io/contract/modules/plugins/provider-inputs";
import {
	type DeclaredEntitySchemaReference,
	resolveDeclaredOwner,
	resolveSelfOwner,
	resolveSelfReference,
} from "@ryot-io/contract/modules/plugins/references";
import { resolvePluginDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { bindArguments } from "@ryot-io/contract/modules/ryotql/parameters";
import { mapRowSourceQueryReferences } from "@ryot-io/contract/modules/ryotql/row-source";
import {
	AuthoredEntityBrowserSavedViewSettings,
	AuthoredResultsTableSavedViewSettings,
	type AuthoredSavedViewTableColumn,
	mapColumnTexts,
} from "@ryot-io/contract/modules/saved-views/schemas";
import { PluginId } from "@ryot-io/contract/schema/brands";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { stampNamespace } from "@ryot-io/i18n/message";
import { Array as Arr, Result, Schema } from "effect";

import { prepareSavedViewDocument } from "./saved-view-queries";
import { pluginPageSettingsIssue } from "./saved-views";
import { materializeSignalSchedule } from "./signal-schedules";
import type { CalendarSourceDefinition, DefinitionSource, SavedViewDefinition } from "./snapshot";

export const materializeSavedView = (
	definition: PluginManifest["savedViews"][number],
	pluginId: string,
	client: PluginManifest["client"],
): SavedViewDefinition => {
	const dataSources =
		definition.dataSources === null
			? null
			: Result.getOrThrow(resolvePluginDocument(PluginId.make(pluginId), definition.dataSources));
	const parsedArguments = bindArguments(dataSources?.parameters, definition.arguments);
	if (Result.isFailure(parsedArguments)) {
		throw new Error(
			`Invalid saved view ${definition.slug}: ${parsedArguments.failure.map(({ message }) => message).join("; ")}`,
		);
	}
	const argumentsValue = Result.getOrThrow(
		Schema.decodeUnknownResult(Schema.Record(Schema.String, JsonValue))(parsedArguments.success),
	);
	if (definition.renderer.kind === "plugin") {
		const page = client?.exports?.[definition.renderer.exportName];
		const issue = pluginPageSettingsIssue(definition.settings, page?.kind === "page" ? page : null);
		if (issue) {
			throw new Error(
				`Invalid saved view ${definition.slug}: ${issue.code === "renderer-not-found" ? `plugin renderer '${definition.renderer.exportName}' is not an advertised page export` : issue.message}`,
			);
		}
		return {
			...definition,
			pluginId,
			dataSources,
			arguments: argumentsValue,
			renderer: { pluginId, kind: "plugin" as const, exportName: definition.renderer.exportName },
		};
	}
	const rendererName = definition.renderer.name;
	const invalidSettings = () =>
		new Error(`Invalid saved view ${definition.slug}: invalid ${rendererName} settings`);
	const stampColumns = (columns: Arr.NonEmptyReadonlyArray<AuthoredSavedViewTableColumn>) =>
		Arr.map(columns, (column) => mapColumnTexts(column, (text) => stampNamespace(pluginId, text)));
	let settings: typeof definition.settings;
	if (rendererName === "entity-browser" || rendererName === "collection-browser") {
		const decoded = Schema.decodeUnknownResult(AuthoredEntityBrowserSavedViewSettings)(
			definition.settings,
		);
		if (Result.isFailure(decoded)) {
			throw invalidSettings();
		}
		const resolveSubjectSchema = ({ slug, owner }: DeclaredEntitySchemaReference) => ({
			slug,
			owner: resolveDeclaredOwner(pluginId)(owner),
		});
		const { subject, tableColumns } = decoded.success;
		settings = {
			...decoded.success,
			tableColumns: tableColumns === null ? null : stampColumns(tableColumns),
			subject: { ...subject, schemas: Arr.map(subject.schemas, resolveSubjectSchema) },
		};
	} else {
		const decoded = Schema.decodeUnknownResult(AuthoredResultsTableSavedViewSettings)(
			definition.settings,
		);
		if (Result.isFailure(decoded)) {
			throw invalidSettings();
		}
		settings = { ...decoded.success, columns: stampColumns(decoded.success.columns) };
	}
	return {
		...definition,
		pluginId,
		settings,
		arguments: argumentsValue,
		renderer: definition.renderer,
		dataSources:
			dataSources === null
				? null
				: Result.getOrThrow(prepareSavedViewDocument(definition.renderer, settings, dataSources)),
	};
};

export const materializeCalendarSource = (
	definition: NonNullable<PluginManifest["calendarSources"]>[number],
	pluginId: string,
): CalendarSourceDefinition => ({
	pluginId,
	icon: definition.icon,
	name: definition.name,
	slug: definition.slug,
	startAt: definition.startAt,
	...(definition.instantAt === undefined ? {} : { instantAt: definition.instantAt }),
	art: definition.art ?? null,
	done: definition.done ?? null,
	opens: definition.opens ?? null,
	precision: definition.precision,
	query: mapRowSourceQueryReferences(definition.query, resolveSelfReference(pluginId)),
	caption:
		definition.caption === undefined
			? null
			: {
					params: definition.caption.params,
					text: stampNamespace(pluginId, definition.caption.text),
				},
	together:
		definition.together === undefined
			? null
			: {
					params: definition.together.params,
					text: stampNamespace(pluginId, definition.together.text),
				},
	subject: {
		entityAlias: definition.subject.entityAlias,
		schemas: Arr.map(definition.subject.schemas, ({ slug, owner }) => ({
			slug,
			owner: resolveDeclaredOwner(pluginId)(owner),
		})),
	},
});

const materializeBrowse = (
	browse: AuthoredEntitySchemaBrowse,
	pluginId: string,
	providers: ReadonlyArray<{ readonly slug: string; readonly name: ManifestText }>,
): EntitySchemaBrowse => ({
	fields: browse.fields.map((browseField) =>
		resolveBrowseField(browseField, {
			owner: resolveSelfOwner(pluginId),
			reference: resolveSelfReference(pluginId),
			text: (text) => stampNamespace(pluginId, text),
			providerChoices: providers.map(({ slug, name }) => ({
				value: slug,
				label: stampNamespace(pluginId, name),
			})),
		}),
	),
});

const stampProjection = <Projection extends PluginProjection>(
	pluginId: string,
	projection: undefined | Projection,
) =>
	projection === undefined
		? {}
		: {
				projection: {
					...projection,
					propertiesSchema: stampPropertySchema(pluginId, projection.propertiesSchema),
				},
			};

const stampLibrary = (
	pluginId: string,
	{ bulkActions, entryActions, ...library }: typeof AuthoredProviderLibraryMembership.Type,
): ProviderLibraryMembership => ({
	...library,
	entryActions: entryActions.map((action) => ({
		...action,
		label: stampNamespace(pluginId, action.label),
	})),
	...(bulkActions
		? {
				bulkActions: bulkActions.map(({ label, warning, ...action }) => ({
					...action,
					label: stampNamespace(pluginId, label),
					...(warning ? { warning: stampNamespace(pluginId, warning) } : {}),
				})),
			}
		: {}),
});

const stampEditor = (
	pluginId: string,
	{ createTitle, relationships, ...editor }: PluginEntityEditor,
): EntityEditorDeclaration => ({
	...editor,
	...(createTitle ? { createTitle: stampNamespace(pluginId, createTitle) } : {}),
	relationships: relationships.map(({ name, ...relationship }) => ({
		...relationship,
		...(name ? { name: stampNamespace(pluginId, name) } : {}),
	})),
});

export const revisionDefinitions = (pluginId: string, manifest: PluginManifest) => ({
	providers: manifest.providers.map(({ slug, rootEntitySchemaSlug }) => ({
		slug,
		rootEntitySchemaSlug,
	})),
	savedViews: manifest.savedViews.map((definition) =>
		materializeSavedView(definition, pluginId, manifest.client),
	),
	calendarSources: (manifest.calendarSources ?? []).map((definition) =>
		materializeCalendarSource(definition, pluginId),
	),
	signalSchedules: (manifest.signalSchedules ?? []).map((definition) =>
		materializeSignalSchedule(definition, pluginId),
	),
	integrationProviders: manifest.integrationProviders.map((definition) => ({
		...definition,
		settingsSchema: stampPropertySchema(pluginId, definition.settingsSchema),
	})),
	signalSchemas: manifest.signalSchemas.map((definition) => ({
		...definition,
		pluginId,
		propertiesSchema: stampPropertySchema(pluginId, definition.propertiesSchema),
	})),
	relationshipSchemas: manifest.relationshipSchemas.map(({ projection, ...definition }) => ({
		...definition,
		pluginId,
		...stampProjection(pluginId, projection),
		propertiesSchema: stampPropertySchema(pluginId, definition.propertiesSchema),
	})),
	importSources: manifest.importSources.map((source) => ({
		...source,
		inputSchema: stampPropertySchema(pluginId, source.inputSchema),
		workflowScriptSlug:
			manifest.workflows.find(({ slug }) => slug === source.workflowSlug)?.scriptSlug ?? null,
	})),
	providerOperations: manifest.scripts.flatMap((script) =>
		script.kind === "provider"
			? script.providerOperations.map((operation) => ({
					operation,
					providerSlug: script.slug,
					scriptSlug: providerOperationScriptSlug(script.slug, operation),
					optionsSchema:
						operation === "search" && script.searchOptionsSchema
							? stampPropertySchema(pluginId, script.searchOptionsSchema)
							: null,
				}))
			: [],
	),
	entitySchemas: manifest.entitySchemas.map(
		({ browse, editor, library, restriction, ...definition }) => ({
			...(editor ? { editor: stampEditor(pluginId, editor) } : {}),
			...(restriction
				? { restriction: { ...restriction, label: stampNamespace(pluginId, restriction.label) } }
				: {}),
			...(library ? { library: stampLibrary(pluginId, library) } : {}),
			...definition,
			pluginId,
			...(browse
				? {
						browse: materializeBrowse(
							browse,
							pluginId,
							manifest.providers.filter(
								({ rootEntitySchemaSlug }) => rootEntitySchemaSlug === definition.slug,
							),
						),
					}
				: {}),
			mergeIdentityProperties: definition.mergeIdentityProperties ?? [],
			propertiesSchema: stampPropertySchema(pluginId, definition.propertiesSchema),
			eventSchemas: definition.eventSchemas.map(({ projection, ...eventSchema }) => ({
				...eventSchema,
				pluginId,
				...stampProjection(pluginId, projection),
				propertiesSchema: stampPropertySchema(pluginId, eventSchema.propertiesSchema),
			})),
		}),
	),
});

export const mergeManifestDefinitions = (
	base: DefinitionSource,
	plugins: ReadonlyArray<{ readonly id: string; readonly manifest: PluginManifest }>,
): DefinitionSource => {
	const revisions = plugins.map(({ id, manifest }) => revisionDefinitions(id, manifest));
	return {
		savedViews: [...base.savedViews, ...revisions.flatMap(({ savedViews }) => savedViews)],
		signalSchemas: [
			...base.signalSchemas,
			...revisions.flatMap(({ signalSchemas }) => signalSchemas),
		],
		entitySchemas: [
			...base.entitySchemas,
			...revisions.flatMap(({ entitySchemas }) => entitySchemas),
		],
		calendarSources: [
			...base.calendarSources,
			...revisions.flatMap(({ calendarSources }) => calendarSources),
		],
		relationshipSchemas: [
			...revisions.flatMap(({ relationshipSchemas }) => relationshipSchemas),
			...base.relationshipSchemas,
		],
	};
};
