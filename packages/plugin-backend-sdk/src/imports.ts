import { LifecycleCommand } from "@ryot-app/contract/modules/automations/lifecycle";
import {
	INGESTION_CAPTURE_MAX_BYTES,
	IngestionActivity,
	IngestionAttribution,
	IngestionIssue,
	IngestionOutcome,
	IngestionPlan,
	IngestionReason,
	IngestionSummary,
} from "@ryot-app/contract/modules/imports/ingestion";
import { KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW } from "@ryot-app/contract/modules/plugins/execution";
import { DefinitionOwner } from "@ryot-app/contract/modules/plugins/references";
import { SANDBOX_SCRATCH_MAX_BYTES } from "@ryot-app/contract/modules/scripts/wire";
import { RelationshipKey } from "@ryot-app/contract/schema/brands";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { strictStruct } from "@ryot-app/contract/schema/utils";
import { LocalMessage } from "@ryot-app/i18n/message";
import {
	readArtifactRange,
	type SandboxScratchChunk,
	writeScratchChunks,
} from "@ryot-app/plugin-backend-sdk/filesystem";
import { DateTime, Effect, Option, Result, Schema } from "@ryot-app/plugin-kit/effect";

import {
	PLUGIN_KIT_IMPORT_INPUTS_IMPORT,
	PLUGIN_KIT_MESSAGES_IMPORT,
	PLUGIN_KIT_SCHEMA_IMPORT,
	SANDBOX_RUNTIME_EXTERNAL_SPECIFIERS,
	SANDBOX_SDK_AUTOMATION_IMPORT,
	SANDBOX_SDK_FILESYSTEM_IMPORT,
	SANDBOX_SDK_IMPORT_WIRE_IMPORT,
	SANDBOX_SDK_PROVIDER_IMPORT,
	SANDBOX_SDK_ROOT_IMPORT,
	SANDBOX_SDK_WORKFLOW_IMPORT,
} from "./runtime-registry";
import { defineWorkflowReference } from "./workflow/references";

export { LifecycleCommand };
export * from "./runtime-registry";

/** The entry point of the assistant's program wrapper, which only assistant code may import. */
export const SANDBOX_ASSISTANT_PROGRAM_IMPORT = "@ryot-app/plugin-backend-sdk/agent";

export const SANDBOX_SDK_IMPORTS = [
	SANDBOX_SDK_ROOT_IMPORT,
	SANDBOX_SDK_AUTOMATION_IMPORT,
	"@ryot-app/plugin-backend-sdk/folds",
	SANDBOX_SDK_PROVIDER_IMPORT,
	SANDBOX_SDK_WORKFLOW_IMPORT,
	SANDBOX_SDK_FILESYSTEM_IMPORT,
	SANDBOX_SDK_IMPORT_WIRE_IMPORT,
	"@ryot-app/plugin-backend-sdk/csv",
	"@ryot-app/plugin-backend-sdk/driver",
	"@ryot-app/plugin-backend-sdk/markdown-text",
	"@ryot-app/plugin-backend-sdk/operation",
	"@ryot-app/plugin-backend-sdk/wire",
	PLUGIN_KIT_SCHEMA_IMPORT,
	PLUGIN_KIT_MESSAGES_IMPORT,
	PLUGIN_KIT_IMPORT_INPUTS_IMPORT,
	...SANDBOX_RUNTIME_EXTERNAL_SPECIFIERS,
] as const;

const importRecordSchema = Schema.Record(Schema.String, JsonValue);

export const ingestionArtifactsSchema = strictStruct({
	runId: Schema.NonEmptyString,
	captures: Schema.Record(
		Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,100}$/)),
		Schema.NonEmptyString,
	).check(
		Schema.makeFilter(
			(captures) =>
				(Object.keys(captures).length >= 1 && Object.keys(captures).length <= 100) ||
				"Capture grants require 1..100 names",
		),
	),
});

const ingestionIntentFields = {
	operationId: Schema.NonEmptyString,
	attribution: Schema.optional(IngestionAttribution),
	outcome: Schema.optional(
		strictStruct({
			unit: IngestionOutcome.fields.unit,
			recordKind: IngestionOutcome.fields.recordKind,
		}),
	),
};

const hasGenericImportAttribution = (
	command: Schema.Schema.Type<typeof LifecycleCommand>,
	runId: string,
) => {
	const { causation } = command;
	return (
		causation.importRunId === runId &&
		causation.depth === 0 &&
		causation.parentRunId === null &&
		causation.parentTriggerId === null &&
		causation.executionId === causation.rootExecutionId &&
		((causation.source === "import" &&
			causation.integrationId === undefined &&
			causation.initiator.kind === "user") ||
			(causation.source === "integration" &&
				causation.initiator.kind === "integration" &&
				causation.integrationId === causation.initiator.id))
	);
};

export const genericImportFailureSchema = strictStruct({
	message: Schema.String,
	itemIndex: Schema.Finite,
	sourceLabel: Schema.String,
	unit: Schema.NonEmptyString,
	sourceIdentifier: Schema.String,
	recordKind: Schema.NonEmptyString,
	operationId: Schema.NonEmptyString,
	detail: Schema.optionalKey(LocalMessage),
	recordId: Schema.optional(Schema.NonEmptyString),
	entitySchemaSlug: Schema.optional(Schema.String),
	stage: Schema.optional(
		Schema.Literals([
			"input_transformation",
			"provider_resolution",
			"provider_details",
			"event_policy",
			"database_commit",
			"source_fetch",
		]),
	),
});

/** An entity named by its alias within the item, or by the run key an earlier item of the run committed it under. */
export const genericImportEntityReferenceSchema = Schema.Union([
	Schema.String,
	strictStruct({ runKey: Schema.NonEmptyString }),
]);
export type GenericImportEntityReference = Schema.Schema.Type<
	typeof genericImportEntityReferenceSchema
>;

export const genericImportEntityIntentSchema = strictStruct({
	...ingestionIntentFields,
	name: Schema.String,
	alias: Schema.String,
	properties: importRecordSchema,
	entitySchemaSlug: Schema.String,
	entityId: Schema.optional(Schema.String),
	existingOnly: Schema.optional(Schema.Boolean),
	runKey: Schema.optional(Schema.NonEmptyString),
	scope: Schema.optional(Schema.Literals(["global", "user"])),
	providerResolution: Schema.optional(
		strictStruct({
			value: Schema.String,
			providerSlug: Schema.String,
			identifierType: Schema.String,
		}),
	),
	match: Schema.optional(
		strictStruct({
			name: Schema.String,
			properties: importRecordSchema,
			nameNormalization: Schema.optional(Schema.Literals(["exact", "slug"])),
		}),
	),
});

const eventCoalescing = Schema.Union([
	strictStruct({
		kind: Schema.Literal("sample"),
		fingerprint: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
		intervalSeconds: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3600 })),
	}),
	strictStruct({ kind: Schema.Literal("boundary") }),
]);

export const genericImportEventIntentSchema = strictStruct({
	...ingestionIntentFields,
	occurredAt: Schema.String,
	properties: importRecordSchema,
	eventSchemaSlug: Schema.String,
	coalescing: Schema.optional(eventCoalescing),
	entityAlias: genericImportEntityReferenceSchema,
	subjectEntityId: Schema.optional(Schema.NonEmptyString),
	sessionEntityAlias: Schema.optional(genericImportEntityReferenceSchema),
});

export const genericImportCollectionMembershipIntentSchema = strictStruct({
	...ingestionIntentFields,
	collectionName: Schema.String,
	entityAlias: genericImportEntityReferenceSchema,
});

export const genericImportRelationshipIntentSchema = strictStruct({
	key: Schema.optionalKey(RelationshipKey),
	...ingestionIntentFields,
	properties: importRecordSchema,
	relationshipSchemaSlug: Schema.String,
	runKey: Schema.optional(Schema.NonEmptyString),
	sourceAlias: genericImportEntityReferenceSchema,
	targetAlias: genericImportEntityReferenceSchema,
	propertiesMode: Schema.optional(Schema.Literals(["merge", "replace"])),
});

export const genericImportWriteItemSchema = strictStruct({
	itemIndex: Schema.Finite,
	sourceLabel: Schema.String,
	recordId: Schema.NonEmptyString,
	sourceIdentifier: Schema.String,
	owner: Schema.optional(DefinitionOwner),
	events: Schema.Array(genericImportEventIntentSchema),
	subjectEntityAlias: genericImportEntityReferenceSchema,
	entities: Schema.Array(genericImportEntityIntentSchema),
	relationships: Schema.Array(genericImportRelationshipIntentSchema),
	collectionMemberships: Schema.optional(
		Schema.Array(genericImportCollectionMembershipIntentSchema),
	),
});

const genericImportChunkShape = strictStruct({
	items: Schema.Array(genericImportWriteItemSchema).pipe(Schema.check(Schema.isMaxLength(1000))),
	failures: Schema.Array(genericImportFailureSchema).pipe(Schema.check(Schema.isMaxLength(1000))),
});

export const genericImportItemIntents = (item: GenericImportWriteItem) => [
	...item.entities,
	...item.relationships,
	...item.events,
	...(item.collectionMemberships ?? []),
];

export const genericImportChunkOperationIds = (
	chunk: Schema.Schema.Type<typeof genericImportChunkShape>,
) => [
	...chunk.items.flatMap((item) =>
		genericImportItemIntents(item).map(({ operationId }) => operationId),
	),
	...chunk.failures.map((failure) => failure.operationId),
];

export const genericImportChunkSchema = genericImportChunkShape.pipe(
	Schema.check(
		Schema.makeFilter((chunk) => {
			const ids = genericImportChunkOperationIds(chunk);
			return (
				(ids.length <= 1000 &&
					new Set(ids).size === ids.length &&
					new Set(chunk.items.map((item) => item.recordId)).size === chunk.items.length) ||
				"Ingestion chunk identities must be unique and bounded"
			);
		}),
	),
);

export const genericImportWorkflowInputSchema = strictStruct({
	plan: IngestionPlan,
	runId: Schema.String,
	source: Schema.String,
	command: LifecycleCommand,
	sourcePayloadHandle: Schema.NonEmptyString,
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				hasGenericImportAttribution(value.command, value.runId) ||
				"Generic import command attribution does not match the import run",
		),
	),
);

export const genericImportWorkflowResultSchema = strictStruct({
	summary: IngestionSummary,
	issues: Schema.Array(IngestionIssue).pipe(Schema.check(Schema.isMaxLength(1000))),
});

export const genericImportCaptureResultSchema = strictStruct({
	handle: Schema.NonEmptyString,
	captureId: Schema.NonEmptyString,
	inputFingerprint: Schema.NonEmptyString,
});
export const genericImportMaterializeResultSchema = strictStruct({ handle: Schema.NonEmptyString });
export const genericImportArtifactSchema = strictStruct({
	runId: Schema.NonEmptyString,
	captureId: Schema.NonEmptyString,
});
export const genericImportActivityResultSchema = strictStruct({ recorded: Schema.Literal(true) });
export const genericImportSealResultSchema = strictStruct({
	summary: IngestionSummary,
	sealed: Schema.Literal(true),
});
export const genericImportCapturesResultSchema = strictStruct({
	next: Schema.NullOr(Schema.Int),
	captures: Schema.Array(
		strictStruct({
			ordinal: Schema.Int,
			checkpoint: JsonValue,
			captureId: Schema.NonEmptyString,
			inputFingerprint: Schema.NonEmptyString,
		}),
	).pipe(Schema.check(Schema.isMaxLength(100))),
});
export const genericImportApplyResultSchema = strictStruct({
	summary: IngestionSummary,
	issues: Schema.Array(IngestionIssue).pipe(Schema.check(Schema.isMaxLength(1000))),
	confirmed: Schema.Array(
		strictStruct({
			attribution: IngestionAttribution,
			operationId: Schema.NonEmptyString,
			reason: Schema.NullOr(IngestionReason),
			result: Schema.Literals(["created", "updated", "unchanged", "skipped"]),
		}),
	).pipe(Schema.check(Schema.isMaxLength(1000))),
});
export const integrationConfirmationSchema = strictStruct({
	runId: Schema.String,
	final: Schema.Boolean,
	batchId: Schema.String,
	inputFingerprint: Schema.String,
	confirmed: genericImportApplyResultSchema.fields.confirmed,
	part: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
});
export const integrationConfirmationWorkflowInputSchema = strictStruct({
	plan: IngestionPlan,
	integrationContext: JsonValue,
	ingestionConfirmation: integrationConfirmationSchema,
});
export const integrationConfirmationWorkflowResultSchema = strictStruct({
	confirmed: Schema.Literal(true),
});

const ordinalSchema = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)));
const encodeCheckpoint = Schema.encodeResult(Schema.fromJsonString(JsonValue));
const captureOperation = strictStruct({
	ordinal: ordinalSchema,
	handle: Schema.NonEmptyString,
	captureId: Schema.NonEmptyString,
	action: Schema.Literal("capture"),
	phase: Schema.Literals(["collection", "application"]),
	checkpoint: JsonValue.pipe(
		Schema.check(
			Schema.makeFilter((value) => {
				const encoded = encodeCheckpoint(value);
				return (
					(Result.isSuccess(encoded) &&
						new TextEncoder().encode(encoded.success).byteLength <= 16 * 1024) ||
					"Ingestion checkpoint exceeds its byte limit"
				);
			}),
		),
	),
});
const applyOperation = strictStruct({
	ordinal: ordinalSchema,
	batchId: Schema.NonEmptyString,
	action: Schema.Literal("apply"),
	captureId: Schema.NonEmptyString,
	inputFingerprint: Schema.NonEmptyString,
});
const sealOperation = strictStruct({ action: Schema.Literal("seal") });
const activityOperation = strictStruct({
	activity: IngestionActivity,
	action: Schema.Literal("activity"),
});
const materializeOperation = strictStruct({
	captureId: Schema.NonEmptyString,
	action: Schema.Literal("materialize"),
});
const capturesOperation = strictStruct({
	action: Schema.Literal("captures"),
	after: Schema.NullOr(ordinalSchema),
	limit: Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});
const kernelAttributionSchema = Schema.Struct({ runId: Schema.String, command: LifecycleCommand });
const kernelAttributionFilter = Schema.makeFilter(
	(value: typeof kernelAttributionSchema.Type) =>
		hasGenericImportAttribution(value.command, value.runId) ||
		"Generic import command attribution does not match the import run",
);

export const genericImportCaptureInputSchema = strictStruct({
	...kernelAttributionSchema.fields,
	operation: captureOperation,
}).pipe(Schema.check(kernelAttributionFilter));
export const genericImportApplyInputSchema = strictStruct({
	...kernelAttributionSchema.fields,
	operation: applyOperation,
}).pipe(Schema.check(kernelAttributionFilter));
export const genericImportSealInputSchema = strictStruct({
	...kernelAttributionSchema.fields,
	operation: sealOperation,
}).pipe(Schema.check(kernelAttributionFilter));
export const genericImportActivityInputSchema = strictStruct({
	...kernelAttributionSchema.fields,
	operation: activityOperation,
}).pipe(Schema.check(kernelAttributionFilter));
export const genericImportMaterializeInputSchema = strictStruct({
	...kernelAttributionSchema.fields,
	operation: materializeOperation,
}).pipe(Schema.check(kernelAttributionFilter));
export const genericImportCapturesInputSchema = strictStruct({
	...kernelAttributionSchema.fields,
	operation: capturesOperation,
}).pipe(Schema.check(kernelAttributionFilter));
export const genericImportKernelInputSchema = strictStruct({
	...kernelAttributionSchema.fields,
	operation: Schema.Union([
		captureOperation,
		applyOperation,
		sealOperation,
		activityOperation,
		materializeOperation,
		capturesOperation,
	]),
}).pipe(Schema.check(kernelAttributionFilter));

export type GenericImportChunk = Schema.Schema.Type<typeof genericImportChunkSchema>;

export const genericImportCaptureReference = defineWorkflowReference({
	input: genericImportCaptureInputSchema,
	output: genericImportCaptureResultSchema,
	workflowSlug: KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW,
});
export const genericImportMaterializeReference = defineWorkflowReference({
	input: genericImportMaterializeInputSchema,
	output: genericImportMaterializeResultSchema,
	workflowSlug: KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW,
});
export const genericImportCapturesReference = defineWorkflowReference({
	input: genericImportCapturesInputSchema,
	output: genericImportCapturesResultSchema,
	workflowSlug: KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW,
});
export const genericImportApplyReference = defineWorkflowReference({
	input: genericImportApplyInputSchema,
	output: genericImportApplyResultSchema,
	workflowSlug: KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW,
});
export const genericImportActivityReference = defineWorkflowReference({
	input: genericImportActivityInputSchema,
	output: genericImportActivityResultSchema,
	workflowSlug: KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW,
});
export const genericImportSealReference = defineWorkflowReference({
	input: genericImportSealInputSchema,
	output: genericImportSealResultSchema,
	workflowSlug: KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW,
});
export type GenericImportFailure = Schema.Schema.Type<typeof genericImportFailureSchema>;
export type GenericImportWriteItem = Schema.Schema.Type<typeof genericImportWriteItemSchema>;

export const IMPORT_RECORD_MAX_BYTES = 3 * 1024 * 1024;

export class ImportPipelineError extends Schema.TaggedError<
	ImportPipelineError,
	{ readonly brand: unique symbol }
>()("ImportPipelineError", { message: Schema.String }) {}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

const joinBytes = (left: Uint8Array, right: Uint8Array) => {
	const joined = new Uint8Array(left.length + right.length);
	joined.set(left);
	joined.set(right, left.length);
	return joined;
};

/** Writes scratch chunks that each fit one ingestion capture and together fit the scratch quota. */
export const writeImportCapture = Effect.fnUntraced(function* (
	chunks: ReadonlyArray<SandboxScratchChunk>,
) {
	let total = 0;
	for (const chunk of chunks) {
		const size =
			typeof chunk.contents === "string"
				? encoder.encode(chunk.contents).length
				: chunk.contents.length;
		if (size > INGESTION_CAPTURE_MAX_BYTES) {
			return yield* new ImportPipelineError({ message: "Import capture exceeds its byte limit" });
		}
		total += size;
	}
	if (total > SANDBOX_SCRATCH_MAX_BYTES) {
		return yield* new ImportPipelineError({ message: "Import captures exceed the scratch quota" });
	}
	return yield* writeScratchChunks(chunks);
});

export const readImportCapture = Effect.fnUntraced(function* (key: string) {
	let bytes = new Uint8Array();
	for (let offset = 0; ;) {
		const range = yield* readArtifactRange(offset, 256 * 1024, key);
		if (range.size > INGESTION_CAPTURE_MAX_BYTES) {
			return yield* new ImportPipelineError({ message: "Import capture exceeds its byte limit" });
		}
		bytes = joinBytes(bytes, range.bytes);
		offset += range.bytes.length;
		if (offset === range.size) {
			return bytes;
		}
		if (!range.bytes.length) {
			return yield* new ImportPipelineError({ message: "Import capture is truncated" });
		}
	}
});

export const importRecordSerializer = <Type, Encoded>(record: Schema.Codec<Type, Encoded>) => {
	const encode = Schema.encodeEffect(Schema.fromJsonString(record));
	return (records: ReadonlyArray<Type>) =>
		Effect.forEach(records, (value) => encode(value)).pipe(
			Effect.map((lines) => lines.join("\n") + (lines.length ? "\n" : "")),
		);
};

/**
 * Reads JSON-line records from granted captures through one reused window per key. A read answers
 * the record at `offset` and the offset after it, or null at the end of the capture.
 */
export const importRecordReader = <Type, Encoded>(
	record: Schema.Codec<Type, Encoded>,
	windowBytes: number,
) => {
	const decode = Schema.decodeEffect(Schema.fromJsonString(record));
	const windows = new Map<string, { size: number; offset: number; bytes: Uint8Array }>();
	return Effect.fnUntraced(function* (key: string, offset: number) {
		let bytes = new Uint8Array();
		for (;;) {
			const position = offset + bytes.length;
			let window = windows.get(key);
			if (!window || position < window.offset || position >= window.offset + window.bytes.length) {
				window = { ...(yield* readArtifactRange(position, windowBytes, key)), offset: position };
				windows.set(key, window);
			}
			const range = window.bytes.subarray(position - window.offset);
			const newline = range.indexOf(10);
			bytes = joinBytes(bytes, newline < 0 ? range : range.subarray(0, newline));
			if (!bytes.length && position === window.size) {
				return null;
			}
			if (bytes.length > IMPORT_RECORD_MAX_BYTES) {
				return yield* new ImportPipelineError({
					message: "Import capture record exceeds its byte limit",
				});
			}
			if (newline >= 0 || offset + bytes.length === window.size) {
				return {
					record: yield* decode(decoder.decode(bytes)),
					next: offset + bytes.length + (newline >= 0 ? 1 : 0),
				};
			}
		}
	});
};

/**
 * Merges one page of the sorted `left` and `right` record captures. A side that is not `final`
 * continues on a later page, so the merge stops when that side runs out.
 */
export const mergeImportRecords = Effect.fnUntraced(function* <Type, Encoded>(input: {
	readonly pageBytes: number;
	readonly leftOffset: number;
	readonly leftFinal: boolean;
	readonly rightOffset: number;
	readonly rightFinal: boolean;
	readonly record: Schema.Codec<Type, Encoded>;
	readonly compare: (left: Type, right: Type) => number;
}) {
	const read = importRecordReader(input.record, input.pageBytes);
	const serialize = importRecordSerializer(input.record);
	let { leftOffset, rightOffset } = input;
	let left = yield* read("left", leftOffset);
	let right = yield* read("right", rightOffset);
	const records: Type[] = [];
	let length = 0;
	while (left || right) {
		if ((!left && !input.leftFinal) || (!right && !input.rightFinal)) {
			break;
		}
		const useLeft = left && (!right || input.compare(left.record, right.record) <= 0);
		const selected = useLeft ? left : right;
		if (!selected) {
			break;
		}
		const size = encoder.encode(yield* serialize([selected.record])).length;
		if (records.length && length + size > input.pageBytes) {
			break;
		}
		records.push(selected.record);
		length += size;
		if (useLeft) {
			leftOffset = selected.next;
			left = yield* read("left", leftOffset);
		} else {
			rightOffset = selected.next;
			right = yield* read("right", rightOffset);
		}
	}
	return {
		leftOffset,
		rightOffset,
		leftDone: left === null,
		rightDone: right === null,
		contents: yield* serialize(records),
	};
});

/** An import progress activity without a wait, batch, parent, or, unless given, an exact total. */
export const importActivityOperation = (
	activity: Partial<Pick<IngestionActivity, "exactTotal">> &
		Omit<IngestionActivity, "wait" | "batchId" | "parentId" | "exactTotal">,
) => ({
	action: "activity" as const,
	activity: { wait: null, batchId: null, parentId: null, exactTotal: null, ...activity },
});

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const importSortedRunSchema = Schema.Struct({ pages: count, prefix: Schema.String });
export type ImportSortedRun = typeof importSortedRunSchema.Type;

/** A merge of two sorted runs into `prefix`, from the first page of each. */
export type SortedRunMerge = {
	readonly page: 0;
	readonly leftPage: 0;
	readonly rightPage: 0;
	readonly leftOffset: 0;
	readonly prefix: string;
	readonly rightOffset: 0;
	readonly left: ImportSortedRun;
	readonly right: ImportSortedRun;
};

const sortedRunMerge = (
	left: ImportSortedRun,
	right: ImportSortedRun,
	prefix: string,
): SortedRunMerge => ({
	left,
	right,
	prefix,
	page: 0,
	leftPage: 0,
	rightPage: 0,
	leftOffset: 0,
	rightOffset: 0,
});

/**
 * Accumulates sorted runs like a binary counter over `runs`: `add` merges equal levels upward, and
 * `finish` merges the remaining levels into one run and empties `runs`. `merge` starts the plugin's
 * merge workflow with the merge's fields and answers the merged run.
 */
export const sortedImportRuns = <Failure, Requirements>(
	runs: Array<null | ImportSortedRun>,
	merge: (merge: SortedRunMerge) => Effect.Effect<ImportSortedRun, Failure, Requirements>,
) => ({
	finish: (prefix: string) =>
		Effect.gen(function* () {
			let result: null | ImportSortedRun = null;
			for (const [level, run] of runs.entries()) {
				if (run) {
					result = result ? yield* merge(sortedRunMerge(result, run, `${prefix}-${level}`)) : run;
				}
			}
			runs.length = 0;
			return result;
		}),
	add: (initial: ImportSortedRun, prefix: string) =>
		Effect.gen(function* () {
			let incoming = initial;
			for (let level = 0; ; level++) {
				const prior = runs[level];
				if (!prior) {
					runs[level] = incoming;
					return;
				}
				incoming = yield* merge(sortedRunMerge(prior, incoming, `${prefix}-${level}`));
				runs[level] = null;
			}
		}),
});

const sortedRunMergeProgressFields = {
	page: count,
	ordinal: count,
	leftPage: count,
	rightPage: count,
	leftOffset: count,
	rightOffset: count,
};
export const sortedRunMergeInputFields = {
	...sortedRunMergeProgressFields,
	runId: Schema.String,
	prefix: Schema.String,
	command: LifecycleCommand,
	left: importSortedRunSchema,
	right: importSortedRunSchema,
};
export const sortedRunMergeOutputSchema = Schema.Struct({
	...sortedRunMergeProgressFields,
	done: Schema.Boolean,
	advancedAt: Schema.String,
});

type SortedRunMergeInput = Schema.Struct.Type<typeof sortedRunMergeInputFields>;

/**
 * Merges the pages of two sorted runs into `prefix` captures, at most 32 pages per workflow step.
 * `merge` runs the plugin's merge activity for one output page and `capture` publishes it through
 * the kernel capture workflow; both stay plugin calls so the compiler records their targets.
 */
export const mergeSortedImportRunPages = Effect.fnUntraced(function* <
	MergeFailure,
	MergeRequirements,
	CaptureFailure,
	CaptureRequirements,
>(
	input: SortedRunMergeInput,
	calls: {
		readonly capture: (
			name: string,
			operation: typeof captureOperation.Type,
		) => Effect.Effect<unknown, CaptureFailure, CaptureRequirements>;
		readonly merge: (
			name: string,
			request: {
				readonly leftOffset: number;
				readonly leftFinal: boolean;
				readonly rightOffset: number;
				readonly rightFinal: boolean;
				readonly ingestionArtifacts: typeof ingestionArtifactsSchema.Type;
			},
		) => Effect.Effect<
			{
				readonly leftDone: boolean;
				readonly rightDone: boolean;
				readonly advancedAt: string;
				readonly leftOffset: number;
				readonly rightOffset: number;
				readonly chunkHandles: ReadonlyArray<string>;
			},
			MergeFailure,
			MergeRequirements
		>;
	},
) {
	let { page, ordinal, leftPage, rightPage, leftOffset, rightOffset } = input;
	let advancedAt = input.command.occurredAt;
	const leftLast = input.left.pages - 1;
	const rightLast = input.right.pages - 1;
	for (let iteration = 0; iteration < 32; iteration++) {
		const captureId = `${input.prefix}-${page}`;
		const result = yield* calls.merge(`merge:${captureId}`, {
			leftOffset,
			rightOffset,
			leftFinal: leftPage === leftLast,
			rightFinal: rightPage === rightLast,
			ingestionArtifacts: {
				runId: input.runId,
				captures: {
					left: `${input.left.prefix}-${leftPage}`,
					right: `${input.right.prefix}-${rightPage}`,
				},
			},
		});
		const handle = result.chunkHandles[0];
		if (!handle) {
			return yield* new ImportPipelineError({
				message: "Sorted run merge did not return a capture",
			});
		}
		yield* calls.capture(`capture:${captureId}`, {
			handle,
			captureId,
			action: "capture",
			ordinal: ordinal++,
			phase: "collection",
			checkpoint: {
				page,
				leftPage,
				rightPage,
				stage: "merge",
				leftOffset: result.leftOffset,
				rightOffset: result.rightOffset,
			},
		});
		page++;
		advancedAt = result.advancedAt;
		leftOffset = result.leftOffset;
		rightOffset = result.rightOffset;
		const done =
			result.leftDone && result.rightDone && leftPage === leftLast && rightPage === rightLast;
		if (result.leftDone && leftPage < leftLast) {
			leftPage++;
			leftOffset = 0;
		}
		if (result.rightDone && rightPage < rightLast) {
			rightPage++;
			rightOffset = 0;
		}
		if (done) {
			return { page, done, ordinal, leftPage, rightPage, leftOffset, advancedAt, rightOffset };
		}
	}
	return { page, ordinal, leftPage, rightPage, leftOffset, advancedAt, rightOffset, done: false };
});

const wallClockPattern = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/;

/**
 * The instant a `YYYY-MM-DD[THH:mm[:ss[.SSS]]]` wall clock names in `timeZone`, or none for an
 * invalid calendar date or a time the zone skips. A repeated time resolves to its earlier instant.
 */
export const zonedWallClockToUtc = (wallClock: string, timeZone: string) => {
	const local = wallClockPattern.test(wallClock) ? DateTime.make(wallClock) : Option.none();
	if (
		Option.isNone(local) ||
		!DateTime.formatIso(local.value).startsWith(wallClock.split(".")[0] ?? wallClock)
	) {
		return Option.none();
	}
	const zoned = DateTime.makeZoned(local.value, {
		timeZone,
		adjustForTimeZone: true,
		disambiguation: "earlier",
	});
	return Option.isSome(zoned) &&
		DateTime.toDate(zoned.value).getTime() === local.value.epochMilliseconds
		? Option.some(DateTime.toUtc(zoned.value))
		: Option.none();
};
