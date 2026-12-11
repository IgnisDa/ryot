import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { Result, Schema } from "effect";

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
	"plugin_read",
	"plugin_create",
	"plugin_write",
	"plugin_edit",
	"plugin_try",
	"plugin_activate",
	"plugin_export",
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
export const DRAFT_READ_MAX_LINES = 2_000;
const draftReadFields = {
	path: optionalInput(Schema.NonEmptyString),
	offset: optionalInput(Schema.Int.check(Schema.isGreaterThan(0))),
	limit: optionalInput(
		Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: DRAFT_READ_MAX_LINES })),
	),
};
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
export const PluginExportInput = strictStruct({
	pluginId: Schema.NonEmptyString,
	draftRevision: optionalInput(PluginDraftRevision),
});
export type PluginExportInput = typeof PluginExportInput.Type;

const ModelPluginTryInput = strictStruct({ ...PluginTryInput.fields, input: Schema.Unknown });

export const AgentToolDescriptor = strictStruct({
	name: AgentToolName,
	description: Schema.String,
	hints: PluginOperationHints,
	title: Schema.NonEmptyString,
	input: PluginOperationJsonSchema,
	approval: Schema.Literals(["none", "per-write", "activation"]),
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
	read_docs: {
		hints: readHints,
		approval: "none",
		name: "read_docs",
		title: "Read docs",
		input: toAgentJsonSchema(ReadDocsInput),
		description:
			"Read Ryot documentation. Without a topic it lists topics. Long topics are split into pages, starting at 1. Read the plugins/with-agents topic before writing a plugin and the client-sdk topic before writing its screens.",
	},
	search: {
		name: "search",
		hints: readHints,
		approval: "none",
		title: "Search capabilities",
		input: toAgentJsonSchema(DiscoveryInput),
		description:
			'Find Ryot capabilities: data schemas and queries, collections, saved views and installed plugin operations and queries. Without a query it lists namespaces. Detail "names" returns IDs, "summary" (default) adds descriptions and hints, "full" adds the TypeScript input and output types used by execute.',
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
	plugin_export: {
		hints: readHints,
		approval: "none",
		name: "plugin_export",
		title: "Export a plugin",
		input: toAgentJsonSchema(PluginExportInput),
		description:
			"Get a link that downloads one of the user's private plugins as an archive of its source, which another Ryot server can install. Without draftRevision it exports the active plugin; with it, the build of the draft at that draftRevision, which must be the draft's current, successful build. Returns the package ID, content hash, file name, link and when the link expires, or why the draft can't be exported. Give the user the link and tell them that Settings > Plugins in Ryot exports a fresh one once it expires. The plugins/with-agents docs topic explains sharing plugins.",
	},
	plugin_read: {
		hints: readHints,
		approval: "none",
		name: "plugin_read",
		title: "Read a plugin",
		input: toAgentJsonSchema(PluginReadInput),
		description:
			"Read the user's private plugin drafts and the source of the system plugins installed for them. Read the plugins/with-agents docs topic before changing or extending one. Without a pluginId it lists the drafts as plugins and the system plugins as installed. With a pluginId and no path it returns the package ID, name and source files with their line counts, with a draft's draft revision, last build with its diagnostics, and built, active and pending revisions. Its api describes the active plugin, which plugins that depend on it build against: client exports, operations, queries, entity types and dependencies with the plugin ID each resolves to; draftDiffers is true when the draft has changes the active plugin lacks. With a path it returns that file's numbered lines from offset (1-based, default 1), up to limit lines (default and maximum 2000).",
	},
};
