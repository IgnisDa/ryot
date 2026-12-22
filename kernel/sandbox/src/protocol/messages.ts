import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import {
	SandboxExecutionError,
	SandboxScriptMetadata,
} from "@ryot-io/contract/modules/scripts/schemas";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { workflowHostRequestSchema } from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { Result, Schema } from "effect";

import { isBoolean, regExpExec, uncurry } from "../guest/primordials";
import { KiB, MiB, SANDBOX_LIMITS } from "./limits";

const numberIsSafeInteger = Number.isSafeInteger.bind(Number);
const mathCeil = Math.ceil;
const stringEndsWith = uncurry(String.prototype, "endsWith", isBoolean);
const base64Pattern = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export const isBase64 = (value: string) =>
	value.length % 4 === 0 && regExpExec(base64Pattern, value) !== null;

export const base64DecodedLength = (value: string) => {
	let padding = 0;
	if (stringEndsWith(value, "==")) {
		padding = 2;
	} else if (stringEndsWith(value, "=")) {
		padding = 1;
	}
	return (value.length / 4) * 3 - padding;
};

const safeNonNegativeInteger = Schema.Finite.pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				(numberIsSafeInteger(value) && value >= 0) || "Expected a safe nonnegative integer",
		),
	),
);
const rangeLength = Schema.Finite.pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				(numberIsSafeInteger(value) && value >= 1 && value <= MiB) ||
				`Expected a range length from 1 through ${MiB}`,
		),
	),
);

const journalSchema = Schema.Struct({
	length: safeNonNegativeInteger.pipe(
		Schema.check(Schema.isLessThanOrEqualTo(SANDBOX_LIMITS.hostCalls.total)),
	),
	totalBytes: safeNonNegativeInteger.pipe(
		Schema.check(Schema.isLessThanOrEqualTo(SANDBOX_LIMITS.journalBytes)),
	),
	offsets: Schema.Array(safeNonNegativeInteger).pipe(
		Schema.check(Schema.isMaxLength(SANDBOX_LIMITS.hostCalls.total + 1)),
	),
}).pipe(
	Schema.check(
		Schema.makeFilter(({ length, offsets, totalBytes }) => {
			if (
				offsets.length !== length + 1 ||
				offsets[0] !== 0 ||
				offsets[offsets.length - 1] !== totalBytes
			) {
				return "Journal offsets must cover the pinned prefix";
			}
			for (let index = 0; index < offsets.length; index += 1) {
				const offset = offsets[index];
				const previous = offsets[index - 1];
				if (
					offset === undefined ||
					offset > totalBytes ||
					(previous !== undefined && offset < previous)
				) {
					return "Journal offsets must be monotonic safe byte boundaries";
				}
			}
			return true;
		}),
	),
);

const filesystemHintsSchema = Schema.Struct({
	scratch: Schema.Boolean,
	artifact: Schema.Boolean,
	namedArtifacts: Schema.Array(Schema.String),
});

export const SandboxDefinitionInvocationSchema = Schema.Struct({
	context: JsonValue,
	scriptId: Schema.String,
	startedAt: Schema.String,
	executionId: Schema.String,
	metadata: SandboxScriptMetadata,
	compiledFormat: Schema.Literal(1),
	mode: Schema.Literal("definition"),
	checkpoint: Schema.optional(JsonValue),
	journal: Schema.optional(journalSchema),
	apiFunctions: Schema.Array(Schema.String),
	filesystem: Schema.optional(filesystemHintsSchema),
	workflowExecutionId: Schema.optional(Schema.String),
	inlineDurableCapabilities: Schema.optional(Schema.Array(Schema.String)),
}).pipe(
	Schema.check(
		Schema.makeFilter(
			(invocation) =>
				invocation.workflowExecutionId === undefined ||
				invocation.journal !== undefined ||
				"Workflow executions require a host-pinned journal prefix",
		),
	),
);
export type SandboxDefinitionInvocation = typeof SandboxDefinitionInvocationSchema.Type;

const SandboxDeclarationInvocationSchema = Schema.Struct({
	executionId: Schema.String,
	compiledFormat: Schema.Literal(1),
	mode: Schema.Literal("declaration"),
});

export const SandboxInvocationSchema = Schema.Union([
	SandboxDefinitionInvocationSchema,
	SandboxDeclarationInvocationSchema,
]);
export type SandboxInvocation = typeof SandboxInvocationSchema.Type;

export const journalReadArgsSchema = Schema.Struct({
	length: rangeLength,
	offset: safeNonNegativeInteger,
});

const maxRangeBase64Length = mathCeil(MiB / 3) * 4;
const base64RangeData = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				(value.length <= maxRangeBase64Length && isBase64(value)) ||
				`Expected at most ${MiB} decoded bytes of base64 data`,
		),
	),
);

export const journalReadResultSchema = Schema.Struct({
	data: base64RangeData,
	offset: safeNonNegativeInteger,
	totalBytes: safeNonNegativeInteger,
});

export const artifactReadRangeArgsSchema = Schema.Struct({
	length: rangeLength,
	offset: safeNonNegativeInteger,
	key: Schema.optional(Schema.String),
});

export const artifactReadRangeResultSchema = Schema.Struct({
	data: base64RangeData,
	size: safeNonNegativeInteger,
	offset: safeNonNegativeInteger,
});

const scratchData = Schema.String.pipe(
	Schema.check(
		Schema.makeFilter(
			(value) =>
				(isBase64(value) && base64DecodedLength(value) <= SANDBOX_LIMITS.scratch.chunkBytes) ||
				"Scratch data exceeds 256 KiB or is not base64",
		),
	),
);
export const scratchWriteArgsSchema = Schema.Struct({
	data: scratchData,
	name: Schema.String,
	final: Schema.Boolean,
	offset: safeNonNegativeInteger,
});

export const InlineBatchSchema = Schema.Struct({
	requests: Schema.NonEmptyArray(workflowHostRequestSchema),
});

export const InlineBatchReplySchema = Schema.Union([
	Schema.Struct({ defer: Schema.Literal(true) }),
	Schema.Struct({ results: Schema.Array(JsonValue) }),
]);

export const SandboxInvocationResponseSchema = Schema.Union([
	Schema.Struct({
		value: JsonValue,
		success: Schema.Literal(true),
		logs: Schema.Array(Schema.String),
		timing: Schema.Struct({ executionMs: Schema.Finite }),
	}),
	Schema.Struct({
		error: SandboxExecutionError,
		success: Schema.Literal(false),
		logs: Schema.Array(Schema.String),
		timing: Schema.Struct({ executionMs: Schema.Finite }),
	}),
]);
export type SandboxInvocationResponse = Schema.Schema.Type<typeof SandboxInvocationResponseSchema>;

export const SIDECAR_PROTOCOL_LIMITS = {
	nameLength: 128,
	partBytes: 64 * KiB,
	consoleEntries: 500,
	frameBytes: 256 * KiB,
	// The sidecar's per-connection cap on preallocated chunked assemblies (`ASSEMBLY_BYTES`).
	assemblyBytes: 64 * MiB,
	messageBytes: { run: 4 * MiB, done: 6 * MiB, hostCall: 2 * MiB, hostResult: 12 * MiB },
	execution: {
		cpuMs: { minimum: 1, maximum: 600_000 },
		deadlineMs: { minimum: 1, maximum: 600_000 },
		heapBytes: { minimum: 8 * MiB, maximum: 1024 * MiB },
		externalBytes: { minimum: MiB, maximum: 1024 * MiB },
	},
} as const;

const boundedInt = (range: { readonly minimum: number; readonly maximum: number }) =>
	Schema.Int.check(Schema.isBetween(range));

const Handle = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/));
const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const Base64 = Schema.String.check(Schema.isPattern(base64Pattern));
export const SIDECAR_GENERATION_MAX = 4_294_967_295;
const Generation = boundedInt({ minimum: 0, maximum: SIDECAR_GENERATION_MAX });

const Seq = safeNonNegativeInteger;
const envelope = { seq: Seq, handle: Handle, generation: Generation };

export const SidecarTier = Schema.Literals(["core", "data", "full"]);
export const SIDECAR_INTERNAL_HOST_CALLS = [
	"artifactReadRange",
	"inlineBatch",
	"journalRead",
	"scratchWrite",
] as const;
const SidecarChunkedFrameType = Schema.Literals(["run", "done", "hostCall", "hostResult"]);

/** The lanes a sandbox process orders CPU between; only work a person waits for goes first. */
export const SidecarLane = Schema.Literals(["interactive", "background"]);
export type SidecarLane = typeof SidecarLane.Type;
export const sidecarLane = (lane: ExecutionLane): SidecarLane =>
	lane === "interactive" ? "interactive" : "background";

export const SidecarRunFrame = Schema.Struct({
	...envelope,
	tier: SidecarTier,
	lane: SidecarLane,
	input: Schema.Json,
	type: Schema.Literal("run"),
	module: Schema.Struct({ sha256: Sha256, source: Schema.String }),
	limits: Schema.Struct({
		cpuMs: boundedInt(SIDECAR_PROTOCOL_LIMITS.execution.cpuMs),
		heapBytes: boundedInt(SIDECAR_PROTOCOL_LIMITS.execution.heapBytes),
		deadlineMs: boundedInt(SIDECAR_PROTOCOL_LIMITS.execution.deadlineMs),
		externalBytes: boundedInt(SIDECAR_PROTOCOL_LIMITS.execution.externalBytes),
	}),
});

export const SidecarHostResultFrame = Schema.Struct({
	...envelope,
	type: Schema.Literal("hostResult"),
	result: Schema.Union([
		Schema.Struct({ value: Schema.Json, status: Schema.Literal("success") }),
		Schema.Struct({ message: Schema.String, status: Schema.Literal("failure") }),
	]),
});

const SidecarCancelFrame = Schema.Struct({ ...envelope, type: Schema.Literal("cancel") });

const SidecarPartFrame = Schema.Struct({
	...envelope,
	data: Base64,
	type: Schema.Literal("part"),
	frameType: SidecarChunkedFrameType,
	count: boundedInt({ minimum: 2, maximum: 256 }),
	index: boundedInt({ minimum: 0, maximum: 255 }),
	byteLength: boundedInt({ minimum: 1, maximum: SIDECAR_PROTOCOL_LIMITS.messageBytes.hostResult }),
});

const SidecarReadyFrame = Schema.Struct({
	generation: Generation,
	seccompOnly: Schema.Boolean,
	type: Schema.Literal("ready"),
	heapHeadroomBytes: boundedInt({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
});

export const SidecarHostCallFrame = Schema.Struct({
	...envelope,
	args: Base64,
	type: Schema.Literal("hostCall"),
	name: Schema.String.check(
		Schema.isMinLength(1),
		Schema.isMaxLength(SIDECAR_PROTOCOL_LIMITS.nameLength),
	),
});

/** Says that the sidecar no longer holds the bytes of a call's result. */
const SidecarHostResultTakenFrame = Schema.Struct({
	...envelope,
	type: Schema.Literal("hostResultTaken"),
});

const SidecarOutcome = Schema.Union([
	Schema.Struct({ value: Schema.Json, status: Schema.Literal("completed") }),
	Schema.Struct({ status: Schema.Literal("cancelled") }),
	Schema.Struct({
		message: Schema.String,
		status: Schema.Literal("limit"),
		limit: Schema.Literals(["heap", "external", "cpu", "deadline"]),
	}),
	Schema.Struct({
		message: Schema.String,
		status: Schema.Literal("failed"),
		phase: Schema.Literals([
			"protocol",
			"admission",
			"integrity",
			"resolution",
			"evaluation",
			"execution",
			"result",
		]),
	}),
]);

export const SidecarDoneFrame = Schema.Struct({
	...envelope,
	outcome: SidecarOutcome,
	type: Schema.Literal("done"),
	usage: Schema.Struct({
		heapBytes: boundedInt({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
		cpuWaitMs: boundedInt({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
		externalBytes: boundedInt({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
	}),
	console: Schema.Struct({
		truncated: Schema.Boolean,
		entries: Schema.Array(
			Schema.Struct({
				message: Schema.String,
				level: Schema.Literals(["debug", "info", "log", "warn", "error"]),
			}),
		).check(Schema.isMaxLength(SIDECAR_PROTOCOL_LIMITS.consoleEntries)),
	}),
});

const SidecarDrainingFrame = Schema.Struct({
	generation: Generation,
	type: Schema.Literal("draining"),
	reason: Schema.Literals(["executions", "memory"]),
});

const SidecarFatalFrame = Schema.Struct({
	handle: Handle,
	generation: Generation,
	type: Schema.Literal("fatal"),
	reason: Schema.Literal("termination-ignored"),
});

export const SidecarInboundFrame = Schema.Union([
	SidecarRunFrame,
	SidecarHostResultFrame,
	SidecarCancelFrame,
	SidecarPartFrame,
]);
export type SidecarInboundFrame = typeof SidecarInboundFrame.Type;
export type SidecarInboundLogicalMessage = Exclude<SidecarInboundFrame, { readonly type: "part" }>;

export const SidecarOutboundFrame = Schema.Union([
	SidecarReadyFrame,
	SidecarHostCallFrame,
	SidecarHostResultTakenFrame,
	SidecarDoneFrame,
	SidecarDrainingFrame,
	SidecarFatalFrame,
	SidecarPartFrame,
]);
export type SidecarOutboundFrame = typeof SidecarOutboundFrame.Type;

export class SidecarProtocolError extends Schema.TaggedError<
	SidecarProtocolError,
	{ readonly brand: unique symbol }
>()("SidecarProtocolError", {
	message: Schema.String,
	reason: Schema.Literals(["framing", "payload"]),
}) {}

const parseOptions = { onExcessProperty: "error" } as const;
const decoder = new TextDecoder("utf-8", { fatal: true });
const sidecarInboundJson = Schema.fromJsonString(SidecarInboundFrame);
const encodeInboundJson = Schema.encodeResult(sidecarInboundJson, parseOptions);
const decodeOutboundValue = Schema.decodeUnknownResult(SidecarOutboundFrame, parseOptions);

const payloadError = (message: string) => new SidecarProtocolError({ message, reason: "payload" });

export const encodeSidecarInboundLogicalMessage = (frame: SidecarInboundFrame) => {
	const encoded = encodeInboundJson(frame);
	if (Result.isFailure(encoded)) {
		throw payloadError(encoded.failure.message);
	}
	return encoded.success;
};

export const parseSidecarOutboundJson = (bytes: Uint8Array): unknown => {
	if (bytes.byteLength > SIDECAR_PROTOCOL_LIMITS.messageBytes.done) {
		throw payloadError(
			`logical message exceeds ${SIDECAR_PROTOCOL_LIMITS.messageBytes.done} bytes`,
		);
	}
	try {
		return JSON.parse(decoder.decode(bytes));
	} catch (error) {
		throw payloadError(error instanceof Error ? error.message : "invalid JSON payload");
	}
};

export const decodeSidecarOutboundFrame = (value: unknown, byteLength: number) => {
	const decoded = decodeOutboundValue(value);
	if (Result.isFailure(decoded)) {
		throw payloadError(decoded.failure.message);
	}
	const frame = decoded.success;
	let maximumBytes = SIDECAR_PROTOCOL_LIMITS.frameBytes;
	if (frame.type === "hostCall") {
		maximumBytes = SIDECAR_PROTOCOL_LIMITS.messageBytes.hostCall;
	} else if (frame.type === "done") {
		maximumBytes = SIDECAR_PROTOCOL_LIMITS.messageBytes.done;
	}
	if (byteLength > maximumBytes) {
		throw payloadError(`logical ${frame.type} message exceeds ${maximumBytes} bytes`);
	}
	return frame;
};

export const decodeSidecarOutboundLogicalMessage = (bytes: Uint8Array) =>
	decodeSidecarOutboundFrame(parseSidecarOutboundJson(bytes), bytes.byteLength);
