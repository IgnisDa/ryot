import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { Result, Schema } from "effect";

import {
	PluginCaptureLayout,
	PluginDraftRevision,
	PluginTemplateName,
} from "../modules/plugins/drafts";
import { PluginOperationJsonSchema } from "../modules/plugins/manifest/scripts";
import { QueryPage } from "../modules/ryotql/request";
import { PluginPackageSegment } from "./brands";
import { CapabilityHints, readHints, writeHints } from "./capability";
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
	"plugin_capture",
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
	acknowledgeUntried: optionalInput(Schema.Boolean),
});
export type PluginActivateInput = typeof PluginActivateInput.Type;
const pluginTryFields = {
	pluginId: Schema.NonEmptyString,
	input: Schema.optional(JsonValue),
	draftRevision: PluginDraftRevision,
	query: optionalInput(Schema.NonEmptyString),
	operation: optionalInput(Schema.NonEmptyString),
	pages: optionalInput(Schema.Record(Schema.String, QueryPage)),
	arguments: optionalInput(Schema.Record(Schema.String, JsonValue)),
};
type PluginTryTarget =
	| { readonly operation: string; readonly query?: null | undefined }
	| { readonly query: string; readonly operation?: null | undefined };
// Exactly one target is a filter rather than a union, so the input's JSON schema stays one object.
export const PluginTryInput = strictStruct(pluginTryFields).pipe(
	Schema.refine(
		(value): value is typeof value & PluginTryTarget =>
			(value.operation == null) !== (value.query == null),
		{ message: "Give exactly one of operation or query" },
	),
);
export type PluginTryInput = typeof PluginTryInput.Type;
export const PluginExportInput = strictStruct({
	pluginId: Schema.NonEmptyString,
	draftRevision: optionalInput(PluginDraftRevision),
});
export type PluginExportInput = typeof PluginExportInput.Type;
export const PluginCaptureInput = strictStruct({
	pluginId: Schema.NonEmptyString,
	layout: optionalInput(PluginCaptureLayout),
});
export type PluginCaptureInput = typeof PluginCaptureInput.Type;

const ModelPluginTryInput = strictStruct({
	...pluginTryFields,
	input: Schema.optional(Schema.Unknown),
});

export const AgentToolDescriptor = strictStruct({
	name: AgentToolName,
	hints: CapabilityHints,
	description: Schema.String,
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

export const agentTools: { readonly [Name in AgentToolName]: AgentToolDescriptor } = {
	read_docs: {
		hints: readHints,
		approval: "none",
		name: "read_docs",
		title: "Read docs",
		input: toAgentJsonSchema(ReadDocsInput),
		description:
			"Read Ryot documentation. Without a topic it lists topics. Long topics are split into pages, starting at 1.",
	},
	plugin_write: {
		approval: "none",
		hints: writeHints,
		name: "plugin_write",
		title: "Write plugin files",
		input: toAgentJsonSchema(PluginWriteInput),
		description:
			"Create or replace whole files of a plugin draft at expectedDraftRevision, then build it. Give each file as { path, text } with its UTF-8 source. Returns the new draftRevision with the build: the staged revision with the authority it adds over the active revision and its warnings, or diagnostics to repair.",
	},
	search: {
		name: "search",
		hints: readHints,
		approval: "none",
		title: "Search capabilities",
		input: toAgentJsonSchema(DiscoveryInput),
		description:
			'Find Ryot capabilities: data schemas and queries, collections, saved views and installed plugin operations and queries. Without a query it lists namespaces, with any instructions each plugin gives agents. Detail "names" returns IDs, "summary" (default) adds descriptions and hints, "full" adds the TypeScript input and output types used by execute.',
	},
	plugin_capture: {
		hints: readHints,
		approval: "none",
		name: "plugin_capture",
		title: "See a plugin preview",
		input: toAgentJsonSchema(PluginCaptureInput),
		description:
			'See how a plugin draft\'s screen looks: the latest capture the person took of its preview in Ryot, as an image. layout is "phone" or "full"; without it, the newest capture of either. Returns the image with its layout, the draftRevision it shows, the draft\'s currentDraftRevision, when it was captured and its width and height in pixels; stale is true when the draft changed since.',
	},
	plugin_export: {
		hints: readHints,
		approval: "none",
		name: "plugin_export",
		title: "Export a plugin",
		input: toAgentJsonSchema(PluginExportInput),
		description:
			"Get a link that downloads one of the person's private plugins as an archive of its source, which another Ryot server can install. Without draftRevision it exports the active plugin; with it, the build of the draft at that draftRevision, which must be the draft's current, successful build. Returns the package ID, content hash, file name, link and when the link expires, or why the draft can't be exported.",
	},
	execute: {
		name: "execute",
		title: "Run a script",
		approval: "per-write",
		input: toAgentJsonSchema(ExecuteInput),
		hints: { readOnly: false, idempotent: false, destructive: true },
		description:
			'Run TypeScript in a sandbox. `code` is the body of an async function with `ryot` in scope. Call capabilities with `await ryot.call(id, input)` and `return` a JSON result, for example `return await ryot.call("kernel:collections.list", {});`. Reads run immediately; a write that needs approval waits for it, and throws when declined or refused. There is no network, import or timer access. Type errors are reported before anything runs.',
	},
	plugin_edit: {
		approval: "none",
		hints: writeHints,
		name: "plugin_edit",
		title: "Edit a plugin draft",
		input: toAgentJsonSchema(PluginEditInput),
		description:
			"Change files of a plugin draft at expectedDraftRevision, then build it. Each edit is { path, oldText, newText } to replace text that occurs exactly once (or every occurrence with replaceAll), { path, text } to create or overwrite a file, or { path, delete: true } to remove a file. Edits apply in order. Returns the new draftRevision with the build: the staged revision with the authority it adds over the active revision and its warnings, or diagnostics to repair with another edit.",
	},
	plugin_activate: {
		hints: writeHints,
		approval: "activation",
		name: "plugin_activate",
		title: "Activate a plugin",
		input: toAgentJsonSchema(PluginActivateInput),
		description:
			"Activate the build of a plugin draft at draftRevision, making it the plugin the person runs. While operations or queries the build adds or changes have no completed plugin_try of their current form, it first returns them as untried and activates nothing; only a call after that answer, with acknowledgeUntried true, activates without trying them. When the build adds authority over the active plugin or changes stored data, the person approves it first; without a way to ask, the activation waits for the person's approval in Ryot. Returns the active content hash, the untried operations and queries, or the pending review with an instruction.",
	},
	plugin_try: {
		approval: "none",
		hints: writeHints,
		name: "plugin_try",
		title: "Try a plugin operation or query",
		input: toAgentJsonSchema(ModelPluginTryInput),
		description:
			"Dry-run an operation or a declared query of a plugin draft's build at draftRevision against the person's real data, without writing anything. Give exactly one of operation, with its input (default {}), or query, with its arguments and pages. An operation's outbound HTTP calls still happen, to the origins the draft declares; host calls that store values are refused. Returns an operation's output, a summary of the changes it would write by part and schema, and its logs; a query's response; or why the run failed or was refused, with the logs of a script that ran. Every result has timing in milliseconds: totalMs for the whole call and, for a completed query, pageMs for reading this page of its result sets.",
	},
	plugin_create: {
		approval: "none",
		hints: writeHints,
		name: "plugin_create",
		title: "Create a plugin",
		input: toAgentJsonSchema(PluginCreateInput),
		description:
			'Create a private plugin draft from a template, then build it. template is "blank", "tracker" (an item type with a log operation and a list view), "screen" (a screen over existing data) or "provider" (fetches from an outside API). name is the plugin\'s English name and slug its lowercase package name; the package ID is <publisher>/<slug>. For screens, lead with the main task and real records, use the UI SDK SegmentedControl for exclusive choices, and keep empty states actionable. Avoid nested cards, decorative labels and status badges for normal states. Returns the pluginId and draftRevision with the build: the staged revision with the authority it adds over the active revision and its warnings, or diagnostics to repair.',
	},
	plugin_read: {
		hints: readHints,
		approval: "none",
		name: "plugin_read",
		title: "Read a plugin",
		input: toAgentJsonSchema(PluginReadInput),
		description:
			"Read the person's private plugin drafts and the source of the system plugins installed for them. Without a pluginId it lists the drafts as plugins and the system plugins as installed. With a pluginId and no path it returns the package ID, name and source files with their line counts, with a draft's draft revision, last build with its diagnostics, and built, active and pending revisions. Its api describes the active plugin, which plugins that depend on it build against: client exports, operations, queries, entity types and dependencies with the plugin ID each resolves to; draftDiffers is true when the draft has changes the active plugin lacks. With a path it returns that file's numbered lines from offset (1-based, default 1), up to limit lines (default and maximum 2000).",
	},
};
