import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { Effect, Result, Schema, SchemaGetter, SchemaIssue } from "effect";
import { Base64 } from "effect/encoding";

import {
	ClientRendererFile,
	PageDefinition,
	PageDraftRevisionBody,
	PagePluginQueries,
} from "../modules/pages/schemas";
import { PluginOperationHints, PluginOperationJsonSchema } from "../modules/plugins/manifest";
import { PluginDraftRevision, PluginTemplateName } from "../modules/plugins/workspaces";
import { PluginPackageSegment } from "./brands";
import { JsonValue } from "./json";
import { strictStruct } from "./utils";

const optionalInput = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

export const AgentToolName = Schema.Literals([
	"search",
	"execute",
	"read_docs",
	"page_read",
	"page_edit",
	"page_write",
	"page_publish",
	"plugin_read",
	"plugin_create",
	"plugin_write",
	"plugin_edit",
	"plugin_try",
	"plugin_activate",
]);
export type AgentToolName = typeof AgentToolName.Type;

export const DiscoveryInput = strictStruct({
	query: optionalInput(Schema.String),
	namespace: optionalInput(Schema.NonEmptyString),
	detail: optionalInput(Schema.Literals(["names", "summary", "full"])),
	limit: optionalInput(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type DiscoveryInput = typeof DiscoveryInput.Type;
export const ExecuteInput = strictStruct({ code: Schema.NonEmptyString });
export const ReadDocsInput = strictStruct({
	topic: optionalInput(Schema.NonEmptyString),
	page: optionalInput(Schema.Int.check(Schema.isGreaterThan(0))),
});
export type ReadDocsInput = typeof ReadDocsInput.Type;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const PageWriteFile = strictStruct({ path: Schema.String, text: Schema.String }).pipe(
	Schema.decodeTo(ClientRendererFile, {
		decode: SchemaGetter.transform(({ path, text }) => ({ path, content: Base64.encode(text) })),
		encode: SchemaGetter.transformEffect(({ path, content }) =>
			Effect.try({
				try: () => ({ path, text: utf8.decode(Result.getOrThrow(Base64.decode(content))) }),
				catch: () =>
					new SchemaIssue.InvalidValue({ message: `${path} is not UTF-8 text` }, content),
			}),
		),
	}),
);

const pageWriteFields = {
	name: optionalInput(Schema.NonEmptyString),
	slug: optionalInput(Schema.NonEmptyString),
	pageId: optionalInput(Schema.NonEmptyString),
	expectedDraftRevision: optionalInput(Schema.Int.check(Schema.isGreaterThan(0))),
};
const pageWriteDefinitionFields = { ...PageDefinition.fields, files: Schema.Array(PageWriteFile) };
export const PageWriteInput = strictStruct({
	...pageWriteFields,
	definition: strictStruct(pageWriteDefinitionFields),
});
export type PageWriteInput = typeof PageWriteInput.Type;
export const DRAFT_READ_MAX_LINES = 2_000;
const draftReadFields = {
	path: optionalInput(Schema.NonEmptyString),
	offset: optionalInput(Schema.Int.check(Schema.isGreaterThan(0))),
	limit: optionalInput(
		Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: DRAFT_READ_MAX_LINES })),
	),
};
export const PageReadInput = strictStruct({ pageId: Schema.NonEmptyString, ...draftReadFields });
export type PageReadInput = typeof PageReadInput.Type;
// Some providers constrain tool arguments to the schema's property order, so edits list their
// properties in the order models write them.
export const DraftFileEdit = Schema.Union([
	strictStruct({
		path: Schema.NonEmptyString,

		oldText: Schema.NonEmptyString,

		newText: Schema.String,
		replaceAll: optionalInput(Schema.Boolean),
	}),
	strictStruct({
		path: Schema.NonEmptyString,

		text: Schema.String,
	}),
	strictStruct({ path: Schema.NonEmptyString, delete: Schema.Literal(true) }),
]);
export type DraftFileEdit = typeof DraftFileEdit.Type;
const pageEditFields = {
	...PageDraftRevisionBody.fields,
	edits: Schema.Array(DraftFileEdit),
	pluginQueries: optionalInput(PagePluginQueries),
	entry: optionalInput(PageDefinition.fields.entry),
	pluginDependencies: optionalInput(PageDefinition.fields.pluginDependencies),
};
export const PageEditInput = strictStruct({
	...pageEditFields,
	queries: optionalInput(PageDefinition.fields.queries),
});
export type PageEditInput = typeof PageEditInput.Type;
export const PagePublishInput = PageDraftRevisionBody;

export const PluginReadInput = strictStruct({
	pluginId: optionalInput(Schema.NonEmptyString),
	...draftReadFields,
});
export type PluginReadInput = typeof PluginReadInput.Type;
export const PluginCreateInput = strictStruct({
	slug: PluginPackageSegment,
	name: Schema.NonEmptyString,
	template: PluginTemplateName,
});
export type PluginCreateInput = typeof PluginCreateInput.Type;
const pluginDraftFields = {
	pluginId: Schema.NonEmptyString,
	expectedDraftRevision: PluginDraftRevision,
};
export const PluginWriteInput = strictStruct({
	...pluginDraftFields,
	files: Schema.NonEmptyArray(strictStruct({ text: Schema.String, path: Schema.NonEmptyString })),
});
export type PluginWriteInput = typeof PluginWriteInput.Type;
export const PluginEditInput = strictStruct({
	...pluginDraftFields,
	edits: Schema.NonEmptyArray(DraftFileEdit),
});
export type PluginEditInput = typeof PluginEditInput.Type;
export const PluginActivateInput = strictStruct({
	pluginId: Schema.NonEmptyString,
	draftRevision: PluginDraftRevision,
});
export type PluginActivateInput = typeof PluginActivateInput.Type;
export const PluginTryInput = strictStruct({
	input: JsonValue,
	pluginId: Schema.NonEmptyString,
	operation: Schema.NonEmptyString,
	draftRevision: PluginDraftRevision,
});
export type PluginTryInput = typeof PluginTryInput.Type;

// The full RyotQL grammar is too large and recursive for some providers' tool schemas, so models
// see only the document's top level and tool calls are still decoded with the inputs above.
const ModelOpenObject = Schema.Record(Schema.String, Schema.Unknown);
const ModelPageQueries = strictStruct({
	controls: Schema.optionalKey(ModelOpenObject),
	parameters: Schema.optionalKey(ModelOpenObject),
	queries: Schema.Record(Schema.String, ModelOpenObject),
}).annotate({
	description:
		"A RyotQL document of named queries with optional parameters and controls. Read the @ryot-io/plugin-kit/ryotql docs topic for their shape.",
});
const ModelPageWriteInput = strictStruct({
	...pageWriteFields,
	definition: strictStruct({ ...pageWriteDefinitionFields, queries: ModelPageQueries }),
});
const ModelPageEditInput = strictStruct({
	...pageEditFields,
	queries: optionalInput(ModelPageQueries),
});
const ModelPluginTryInput = strictStruct({ ...PluginTryInput.fields, input: Schema.Unknown });

export const AgentToolDescriptor = strictStruct({
	name: AgentToolName,
	description: Schema.String,
	hints: PluginOperationHints,
	title: Schema.NonEmptyString,
	input: PluginOperationJsonSchema,
	approval: Schema.Literals(["none", "call", "per-write", "activation"]),
});
export type AgentToolDescriptor = typeof AgentToolDescriptor.Type;

const isNeverSchema = (value: unknown) => {
	if (!isObjectRecord(value)) {
		return false;
	}
	const { not: negated, ...others } = value;
	return (
		Object.keys(others).length === 0 && isObjectRecord(negated) && Object.keys(negated).length === 0
	);
};

// Strict structs reject excess keys through a `not` schema that providers refuse, so objects whose
// additional properties can never match are closed with `additionalProperties: false` instead.
const closeStrictObjects = (definitions: Record<string, unknown>, value: unknown): unknown => {
	if (isUnknownArray(value)) {
		return value.map((item) => closeStrictObjects(definitions, item));
	}
	if (!isObjectRecord(value)) {
		return value;
	}
	const entries = Object.entries(value).map(([key, item]) => [
		key,
		closeStrictObjects(definitions, item),
	]);
	const { additionalProperties } = value;
	const { $ref: reference } = isObjectRecord(additionalProperties) ? additionalProperties : {};
	const closed =
		typeof reference === "string" &&
		reference.startsWith("#/$defs/") &&
		isNeverSchema(definitions[decodeURIComponent(reference.slice("#/$defs/".length))]);
	return closed
		? {
				...Object.fromEntries(entries.filter(([key]) => key !== "propertyNames")),
				additionalProperties: false,
			}
		: Object.fromEntries(entries);
};

export const toAgentJsonSchema = (schema: Schema.Top) => {
	const json = Schema.toJsonSchemaDocument(schema, { onExcessProperty: "error" });
	const root = closeStrictObjects(json.definitions, json.schema);
	const definitions = Object.fromEntries(
		Object.entries(json.definitions).flatMap(([name, definition]) =>
			isNeverSchema(definition) ? [] : [[name, closeStrictObjects(json.definitions, definition)]],
		),
	);
	return Result.getOrThrow(
		Schema.decodeUnknownResult(PluginOperationJsonSchema)({
			...(isObjectRecord(root) ? root : {}),
			...(Object.keys(definitions).length > 0 ? { $defs: definitions } : {}),
		}),
	);
};
const readHints = { readOnly: true, idempotent: true, destructive: false };
const writeHints = { readOnly: false, idempotent: false, destructive: false };

export const agentTools: { readonly [Name in AgentToolName]: AgentToolDescriptor } = {
	page_publish: {
		approval: "call",
		hints: writeHints,
		name: "page_publish",
		title: "Publish page",
		input: toAgentJsonSchema(PagePublishInput),
		description: "Publish a compiled page draft revision.",
	},
	read_docs: {
		hints: readHints,
		approval: "none",
		name: "read_docs",
		title: "Read docs",
		input: toAgentJsonSchema(ReadDocsInput),
		description:
			"Read Ryot documentation. Without a topic it lists topics. Long topics are split into pages, starting at 1. Read the pages topic before writing a page and the plugins/with-agents topic before writing a plugin.",
	},
	page_read: {
		hints: readHints,
		approval: "none",
		name: "page_read",
		title: "Read a page draft",
		input: toAgentJsonSchema(PageReadInput),
		description:
			"Read a page's current draft. Without a path it returns the draft revision, entry, queries, dependencies and the list of files with their line counts. With a path it returns that file's numbered lines from offset (1-based, default 1), up to limit lines (default and maximum 2000).",
	},
	search: {
		name: "search",
		hints: readHints,
		approval: "none",
		title: "Search capabilities",
		input: toAgentJsonSchema(DiscoveryInput),
		description:
			'Find Ryot capabilities: data schemas and queries, collections, pages, saved views and installed plugin operations and queries. Without a query it lists namespaces. Detail "names" returns IDs, "summary" (default) adds descriptions and hints, "full" adds the TypeScript input and output types used by execute.',
	},
	page_write: {
		approval: "none",
		hints: writeHints,
		name: "page_write",
		title: "Write a page draft",
		input: toAgentJsonSchema(ModelPageWriteInput),
		description:
			"Create a page draft (name, slug, definition) or replace a whole one (pageId, expectedDraftRevision, definition), then compile it. Give each file as { path, text } with its UTF-8 source. Prefer page_edit for changes to an existing draft. Returns the draft preview identity, or compiler diagnostics to repair before writing again.",
	},
	plugin_activate: {
		hints: writeHints,
		approval: "activation",
		name: "plugin_activate",
		title: "Activate a plugin",
		input: toAgentJsonSchema(PluginActivateInput),
		description:
			"Activate the build of a plugin draft at draftRevision, making it the plugin the user runs. When the build adds authority over the active plugin or changes stored data, the user approves it first; without a way to ask, the activation waits for the user's approval in Ryot. Returns the active content hash, or the pending review with an instruction. The plugins/with-agents docs topic explains approval.",
	},
	plugin_write: {
		approval: "none",
		hints: writeHints,
		name: "plugin_write",
		title: "Write plugin files",
		input: toAgentJsonSchema(PluginWriteInput),
		description:
			"Create or replace whole files of a plugin draft at expectedDraftRevision, then build it. Give each file as { path, text } with its UTF-8 source. Prefer plugin_edit for changes to existing files. Returns the new draftRevision with the build: the staged revision with the authority it adds over the active revision and its warnings, or diagnostics to repair. The plugins/with-agents docs topic explains drafts and builds.",
	},
	plugin_read: {
		hints: readHints,
		approval: "none",
		name: "plugin_read",
		title: "Read a plugin draft",
		input: toAgentJsonSchema(PluginReadInput),
		description:
			"Read the user's private plugin drafts. Read the plugins/with-agents docs topic before changing one. Without a pluginId it lists them. With a pluginId and no path it returns the package ID, name, draft revision, last build with its diagnostics, built, active and pending revisions, and the source files with their line counts. With a path it returns that file's numbered lines from offset (1-based, default 1), up to limit lines (default and maximum 2000).",
	},
	plugin_try: {
		approval: "none",
		hints: writeHints,
		name: "plugin_try",
		title: "Try a plugin operation",
		input: toAgentJsonSchema(ModelPluginTryInput),
		description:
			"Dry-run an operation of a plugin draft's build at draftRevision with its input, against the user's real data, without writing anything. The operation's outbound HTTP calls still happen, to the origins the draft declares; host calls that store values are refused. Returns the operation's output, a summary of the changes it would write by part and schema, and its logs, or why it failed or was refused. The plugins/with-agents docs topic explains dry runs.",
	},
	execute: {
		name: "execute",
		title: "Run a script",
		approval: "per-write",
		input: toAgentJsonSchema(ExecuteInput),
		hints: { readOnly: false, idempotent: false, destructive: true },
		description:
			'Run TypeScript in a sandbox. `code` is the body of an async function with `ryot` in scope. Call capabilities with `await ryot.call(id, input)` and `return` a JSON result, for example `return await ryot.call("kernel:collections.list", {});`. Reads run immediately. Writes the user has not allowed in advance ask for approval, and throw when declined or not allowed. There is no network, import or timer access. Type errors are reported before anything runs.',
	},
	page_edit: {
		approval: "none",
		hints: writeHints,
		name: "page_edit",
		title: "Edit a page draft",
		input: toAgentJsonSchema(ModelPageEditInput),
		description:
			"Change a page draft without resending it, then compile it. Each edit is { path, oldText, newText } to replace text that occurs exactly once (or every occurrence with replaceAll), { path, text } to create or overwrite a file, or { path, delete: true } to remove a file. Edits apply in order. entry, queries, pluginDependencies and pluginQueries replace those definition fields when given. Returns the draft preview identity, or compiler diagnostics with the new draftRevision to repair with another edit.",
	},
	plugin_edit: {
		approval: "none",
		hints: writeHints,
		name: "plugin_edit",
		title: "Edit a plugin draft",
		input: toAgentJsonSchema(PluginEditInput),
		description:
			"Change files of a plugin draft at expectedDraftRevision, then build it. Each edit is { path, oldText, newText } to replace text that occurs exactly once (or every occurrence with replaceAll), { path, text } to create or overwrite a file, or { path, delete: true } to remove a file. Edits apply in order. Returns the new draftRevision with the build: the staged revision with the authority it adds over the active revision and its warnings, or diagnostics to repair with another edit. The plugins/with-agents docs topic explains drafts and builds.",
	},
	plugin_create: {
		approval: "none",
		hints: writeHints,
		name: "plugin_create",
		title: "Create a plugin",
		input: toAgentJsonSchema(PluginCreateInput),
		description:
			'Create a private plugin draft from a template, then build it. template is "blank", "tracker" (an item type with a log operation and a list view), "screen" (a screen over existing data) or "provider" (fetches from an outside API). name is the plugin\'s English name and slug its lowercase package name; the package ID is <publisher>/<slug>. Returns the pluginId and draftRevision with the build: the staged revision with the authority it adds over the active revision and its warnings, or diagnostics to repair. Read the plugins/with-agents docs topic first.',
	},
};
