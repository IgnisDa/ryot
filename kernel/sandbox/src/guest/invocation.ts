import { SandboxFailureKind } from "@ryot-io/contract/errors";
import { SandboxExecutionMetadata } from "@ryot-io/contract/modules/plugins/execution-metadata";
import { ProviderOperationInvocation } from "@ryot-io/contract/modules/plugins/provider-inputs";
import { boundaryReasonOfError } from "@ryot-io/contract/modules/scripts/boundary-reason";
import type { SandboxExecutionError } from "@ryot-io/contract/modules/scripts/schemas";
import { JsonValue } from "@ryot-io/contract/schema/json";
import {
	sandboxManifestSchema,
	type SandboxWorkflowReference,
} from "@ryot-io/plugin-backend-sdk/core";
import { declarationFragment } from "@ryot-io/plugin-backend-sdk/declaration";
import {
	configureSandboxFilesystem,
	type SandboxFilesystemBinding,
} from "@ryot-io/plugin-backend-sdk/filesystem";
import { providerOperationContracts } from "@ryot-io/plugin-backend-sdk/provider";
import type { SandboxHostError } from "@ryot-io/plugin-backend-sdk/wire";
import {
	workflowDurableCallRequestSchema,
	workflowDurableResultSchema,
	type workflowHostRequestSchema,
	type WorkflowReplayJournal,
	type WorkflowReplayJournalEntry,
	workflowReplayJournalEntrySchema,
} from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { Clock, Effect, Schema } from "@ryot-io/plugin-kit/effect";

import {
	chargeSandboxHostCall,
	MiB,
	SANDBOX_LIMITS,
	type SandboxHostCallBudget,
} from "../protocol/limits";
import {
	artifactReadRangeArgsSchema,
	artifactReadRangeResultSchema,
	base64DecodedLength,
	InlineBatchReplySchema,
	InlineBatchSchema,
	isBase64,
	journalReadResultSchema,
	type SandboxDefinitionInvocation,
	type SandboxInvocation,
	type SandboxInvocationResponse,
	SandboxInvocationResponseSchema,
	SandboxInvocationSchema,
	scratchWriteArgsSchema,
} from "../protocol/messages";
import {
	approvedDependencyRuntime,
	disableCodeGeneration,
	installDeclarationDeterminismGuard,
	installWorkflowDeterminismGuard,
} from "./bootstrap";
import {
	isArray,
	isBoolean,
	isNumber,
	isObject,
	regExpExec,
	sealPrimordials,
	stringIncludes,
	uint8ArraySubarray,
	uncurry,
} from "./primordials";
import {
	createLogCollector,
	executionError,
	isRecord,
	type SandboxLogCollector,
} from "./utilities";

const strictOptions = { onExcessProperty: "error" } as const;
const maxInvocationBytes = SANDBOX_LIMITS.execution.requestBytes;
const journalReads = SANDBOX_LIMITS.journalReads;
const scratchChunkBytes = SANDBOX_LIMITS.scratch.chunkBytes;
const consoleMethods = ["log", "info", "warn", "debug", "error"] as const;
let filesystemBinding: undefined | SandboxFilesystemBinding;
configureSandboxFilesystem(() => filesystemBinding);

const encoder = new TextEncoder();
const encodeText = encoder.encode.bind(encoder);
const journalDecoder = new TextDecoder("utf-8", { fatal: true });
const decodeJournalText = journalDecoder.decode.bind(journalDecoder);
const nativeArray = globalThis.Array;
const nativeDate = globalThis.Date;
const nativeDateParse = nativeDate.parse.bind(nativeDate);
const nativeError = globalThis.Error;
const nativeNumber = globalThis.Number;
const nativeString = globalThis.String;
const nativeUint8Array = globalThis.Uint8Array;
const nativeBigInt = globalThis.BigInt;
const objectCreate: (prototype: null) => Record<string, unknown> = Object.create;
const objectDefineProperty = Object.defineProperty;
const objectKeys = Object.keys;
const objectHasOwn = Object.hasOwn;
const jsonParse = JSON.parse.bind(JSON);
const jsonStringify = JSON.stringify.bind(JSON);
const base64Encode = globalThis.btoa.bind(globalThis);
const performanceNow = globalThis.performance.now.bind(globalThis.performance);
const arrayIsArray = nativeArray.isArray;
const sortArray = uncurry(nativeArray.prototype, "sort", isArray);
const arrayIncludes = uncurry<ReadonlyArray<unknown>, boolean>(
	nativeArray.prototype,
	"includes",
	isBoolean,
);
const transferBuffer = uncurry(ArrayBuffer.prototype, "transfer", isObject);
const releaseBytes = (bytes: Uint8Array<ArrayBuffer>) => {
	if (bytes.byteLength > 0) {
		transferBuffer(bytes.buffer, 0);
	}
};
const stringCharCodeAt = uncurry(String.prototype, "charCodeAt", isNumber);
const decodeRangeInto = (data: string, target: Uint8Array, offset: number) =>
	decodeBase64Into(data, target, offset)
		? Effect.void
		: Effect.fail(createFailure("Sandbox bridge returned invalid base64"));
const arrayFrom = nativeArray.from.bind(nativeArray);
const stringFromCharCode = String.fromCharCode.bind(String);
const mathCeil = Math.ceil;
const mathMin = Math.min;
const numberIsFinite = nativeNumber.isFinite.bind(nativeNumber);
const decodeInvocation = Schema.decodeUnknownEffect(
	Schema.fromJsonString(SandboxInvocationSchema),
	strictOptions,
);

type SandboxRunnerPhase = SandboxExecutionError["phase"];

type RunnerPhaseFailure = {
	readonly error: unknown;
	readonly phase: SandboxRunnerPhase;
	readonly kind?: SandboxExecutionError["kind"];
};
type SandboxInvocationBridge = {
	readonly inlineBatch: (args: JsonValue) => JsonValue;
	readonly call: (name: string, args: JsonValue) => Promise<JsonValue>;
};
type DurableWorkflowReference = Pick<
	SandboxWorkflowReference<Schema.ConstraintDecoder<unknown>, Schema.ConstraintDecoder<unknown>>,
	"input" | "output" | "workflowSlug"
>;
type SandboxDefinition = (SandboxExecution | { readonly operations: Record<string, unknown> }) & {
	readonly manifest: Record<string, unknown>;
	readonly definitionType: "ryot:sandbox-script";
};
type SandboxExecution = {
	readonly input: Schema.ConstraintDecoder<unknown>;
	readonly output: Schema.ConstraintCodec<unknown, unknown>;
	readonly run: (
		input: unknown,
		host: Record<string, unknown>,
		execution: { metadata: unknown; startedAt: string; sandboxScriptId: string },
	) => Effect.Effect<unknown, unknown>;
};

const hostResultSchema = Schema.Union([
	Schema.Struct({
		error: Schema.String,
		success: Schema.Literal(false),
		data: Schema.optional(JsonValue),
	}),
	Schema.Struct({ data: JsonValue, success: Schema.Literal(true) }),
]);
const decodeHostResult = Schema.decodeUnknownEffect(hostResultSchema, strictOptions);
const decodeJournalEntry = Schema.decodeUnknownEffect(
	workflowReplayJournalEntrySchema,
	strictOptions,
);
const decodeDurableResult = Schema.decodeUnknownEffect(workflowDurableResultSchema, strictOptions);
const decodeJournalReadResult = Schema.decodeUnknownEffect(journalReadResultSchema, strictOptions);
const decodeArtifactReadRangeResult = Schema.decodeUnknownEffect(
	artifactReadRangeResultSchema,
	strictOptions,
);
const decodeScratchWriteArgs = Schema.decodeEffect(scratchWriteArgsSchema, strictOptions);
const decodeInvocationResponse = Schema.decodeUnknownEffect(
	SandboxInvocationResponseSchema,
	strictOptions,
);
const decodeJsonValue = Schema.decodeUnknownEffect(JsonValue, strictOptions);
const decodeManifest = Schema.decodeUnknownEffect(sandboxManifestSchema, strictOptions);
const decodeExecutionMetadata = Schema.decodeUnknownEffect(SandboxExecutionMetadata, strictOptions);

const hasOwn = objectHasOwn;
const pushArray = <A>(values: A[], value: A) => {
	values[values.length] = value;
	return values.length;
};
const sliceArray = <A>(values: readonly A[], start: number) => {
	const result: A[] = [];
	for (let index = start; index < values.length; index += 1) {
		const value = values[index];
		if (value !== undefined) {
			result[result.length] = value;
		}
	}
	return result;
};
const includesArray = (values: readonly string[], value: string) => {
	for (let index = 0; index < values.length; index += 1) {
		if (values[index] === value) {
			return true;
		}
	}
	return false;
};
const someArray = <A>(values: readonly A[], predicate: (value: A) => boolean) => {
	for (let index = 0; index < values.length; index += 1) {
		const value = values[index];
		if (value !== undefined && predicate(value)) {
			return true;
		}
	}
	return false;
};
const joinArray = (values: readonly string[], separator: string) => {
	let result = "";
	for (let index = 0; index < values.length; index += 1) {
		result += (index === 0 ? "" : separator) + (values[index] ?? "");
	}
	return result;
};
const bytesOf = (value: string) => encodeText(value).byteLength;
const createFailure = (message: string, data?: JsonValue): SandboxHostError =>
	data === undefined ? { message } : { data, message };

const base64Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const base64Values = new nativeArray<number>(128).fill(-1);
for (let index = 0; index < base64Alphabet.length; index += 1) {
	base64Values[stringCharCodeAt(base64Alphabet, index)] = index;
}
const base64Value = (value: string, index: number) => {
	const code = stringCharCodeAt(value, index);
	return code === 61 && index >= value.length - 2 ? 0 : (base64Values[code] ?? -1);
};

const decodeBase64Into = (value: string, target: Uint8Array, offset: number) => {
	const end = offset + base64DecodedLength(value);
	if (!isBase64(value) || end > target.byteLength) {
		return false;
	}
	let output = offset;
	for (let index = 0; index < value.length; index += 4) {
		const first = base64Value(value, index);
		const second = base64Value(value, index + 1);
		const third = base64Value(value, index + 2);
		const fourth = base64Value(value, index + 3);
		if (first < 0 || second < 0 || third < 0 || fourth < 0) {
			return false;
		}
		const bits = (first << 18) | (second << 12) | (third << 6) | fourth;
		target[output++] = bits >>> 16;
		if (output < end) {
			target[output++] = bits >>> 8;
		}
		if (output < end) {
			target[output++] = bits;
		}
	}
	return true;
};

const encodeBase64 = (bytes: Uint8Array) => {
	let binary = "";
	for (let index = 0; index < bytes.length; index += 1) {
		binary += stringFromCharCode(bytes[index] ?? 0);
	}
	return base64Encode(binary);
};

const jsonClone = (value: unknown, label: string): JsonValue => {
	let serialized: string | undefined;
	try {
		serialized = jsonStringify(value);
	} catch {
		throw new nativeError(label + " must be JSON-serializable");
	}
	if (typeof serialized !== "string") {
		throw new nativeError(label + " must be JSON-serializable");
	}
	const decoded = Schema.decodeUnknownResult(JsonValue, strictOptions)(jsonParse(serialized));
	if (decoded._tag === "Failure") {
		throw new nativeError(label + " must be JSON-serializable");
	}
	return decoded.success;
};

const stableJson = (value: unknown): string => {
	if (arrayIsArray(value)) {
		const values = arrayFrom(value, (entry) => stableJson(entry));
		return "[" + joinArray(values, ",") + "]";
	}
	if (isRecord(value)) {
		const keys = objectKeys(value);
		sortArray(keys);
		const fields = arrayFrom(keys, (key) => jsonStringify(key) + ":" + stableJson(value[key]));
		return "{" + joinArray(fields, ",") + "}";
	}
	return nativeString(jsonStringify(value));
};

const readErrorField = (error: unknown, field: "data" | "message"): unknown => {
	try {
		return isRecord(error) ? error[field] : undefined;
	} catch {
		return undefined;
	}
};

const errorMessage = (error: unknown) => {
	const message = readErrorField(error, "message");
	return typeof message === "string" ? message : nativeString(error);
};

const asSandboxHostError = (error: unknown): SandboxHostError => {
	const message = errorMessage(error);
	const data = readErrorField(error, "data");
	if (data === undefined) {
		return createFailure(message);
	}
	try {
		return createFailure(message, jsonClone(data, "Sandbox host error data"));
	} catch {
		return createFailure(message);
	}
};

const chargeHostCall = (budget: SandboxHostCallBudget, name: string) => {
	const message = chargeSandboxHostCall(budget, name);
	return message === null
		? undefined
		: createFailure(message, { operation: name, code: "execution-limit" });
};

const filesystemRejection = (error: unknown) => {
	const failure = asSandboxHostError(error);
	const rejection = new nativeError(failure.message);
	if (failure.data !== undefined) {
		objectDefineProperty(rejection, "data", { enumerable: true, value: failure.data });
	}
	return rejection;
};

const runFilesystemOperation = <A>(operation: Effect.Effect<A, unknown>) =>
	Effect.runPromise(Effect.mapError(operation, filesystemRejection));

const missingGrant = (message: string, operation: string): SandboxHostError =>
	createFailure(message, { operation, code: "missing-artifact-grant" });

const hostFailureKind = (error: unknown): undefined | SandboxExecutionError["kind"] => {
	const data = readErrorField(error, "data");
	return isRecord(data) && data["code"] === "external-uncertain" ? "external-uncertain" : undefined;
};

const phaseFailureKinds: Record<SandboxRunnerPhase, SandboxExecutionError["kind"]> = {
	input: "invalid-input",
	load: "missing-artifact",
	output: "invalid-output",
	execute: "script-failure",
};

const manifestsMatch = (left: unknown, right: SandboxDefinitionInvocation["metadata"]) => {
	if (
		!isRecord(left) ||
		hasOwn(left, "capabilities") ||
		left["kind"] !== right.kind ||
		left["name"] !== right.name ||
		left["slug"] !== right.slug
	) {
		return false;
	}
	return (
		stableJson(left["automationType"]) === stableJson(right.automationType) &&
		stableJson(left["inputProjection"]) === stableJson(right.inputProjection) &&
		stableJson(left["providerOperations"]) === stableJson(right.providerOperations) &&
		stableJson(left["searchOptionsSchema"]) === stableJson(right.searchOptionsSchema)
	);
};

const isSandboxRun = (value: unknown): value is SandboxExecution["run"] =>
	typeof value === "function";

const isSandboxExecution = (value: Record<string, unknown>): value is SandboxExecution =>
	isSandboxRun(value["run"]) && Schema.isSchema(value["input"]) && Schema.isSchema(value["output"]);

const isSandboxDefinition = (value: unknown): value is SandboxDefinition =>
	isRecord(value) &&
	value["definitionType"] === "ryot:sandbox-script" &&
	isRecord(value["manifest"]) &&
	(isSandboxExecution(value) || isRecord(value["operations"]));

const decodeProviderInvocation = Schema.decodeUnknownEffect(
	ProviderOperationInvocation,
	strictOptions,
);

/** The operation a provider invocation names, run with that operation's standard contract. */
const selectProviderOperation = (
	operations: Record<string, unknown>,
	declared: ReadonlyArray<string>,
	context: unknown,
) =>
	decodeProviderInvocation(context).pipe(
		Effect.mapError(
			(error) =>
				({
					phase: "input",
					error: "Provider invocation is invalid: " + nativeString(error),
				}) satisfies RunnerPhaseFailure,
		),
		Effect.flatMap(({ input, operation }) => {
			const run = hasOwn(operations, operation) ? operations[operation] : undefined;
			return isSandboxRun(run) && arrayIncludes(declared, operation)
				? Effect.succeed({ input, execution: { ...providerOperationContracts[operation], run } })
				: Effect.fail({
						phase: "input",
						error: "Provider does not declare operation " + operation,
					} satisfies RunnerPhaseFailure);
		}),
	);

const importCompiledModule = (specifier: string) => {
	if (regExpExec(/^ryot-module:\/[a-f0-9]{64}\.js$/, specifier) === null) {
		return Effect.fail({
			phase: "load",
			error: "Compiled sandbox module specifier is invalid",
		} satisfies RunnerPhaseFailure);
	}
	return Effect.tryPromise({
		try: (): Promise<unknown> => import(specifier),
		catch: (error) => ({ error, phase: "load" }) satisfies RunnerPhaseFailure,
	});
};

const createLazyJournalReader = (
	invocation: SandboxDefinitionInvocation,
	bridge: SandboxInvocationBridge,
): undefined | WorkflowReplayJournal => {
	const journal = invocation.journal;
	if (!journal) {
		return undefined;
	}
	let reads = 0;
	let reservedReads = 0;
	let decodedBytes = 0;
	let reservedReadBytes = 0;

	const read = (index: number): Effect.Effect<WorkflowReplayJournalEntry, SandboxHostError> =>
		Effect.suspend(() => {
			const start = journal.offsets[index];
			const end = journal.offsets[index + 1];
			if (
				index < 0 ||
				index >= journal.length ||
				start === undefined ||
				end === undefined ||
				end <= start
			) {
				return Effect.fail(
					createFailure("Sandbox workflow journal index is outside its pinned prefix"),
				);
			}
			const entryBytes = end - start;
			const estimatedReads = mathCeil(entryBytes / journalReads.sliceBytes);
			if (
				reservedReads + estimatedReads > journalReads.count ||
				reservedReadBytes + entryBytes > journalReads.totalBytes
			) {
				return Effect.fail(
					createFailure("Sandbox workflow journal entry exceeds its reserved replay budget"),
				);
			}
			reservedReads += estimatedReads;
			reservedReadBytes += entryBytes;
			const bytes = new nativeUint8Array(entryBytes);
			const readRange = (position: number): Effect.Effect<void, SandboxHostError> =>
				Effect.suspend(() => {
					if (position >= end) {
						return Effect.void;
					}
					const length = mathMin(
						journalReads.sliceBytes,
						end - position,
						journalReads.totalBytes - decodedBytes,
					);
					if (length < 1 || reads >= journalReads.count) {
						return Effect.fail(createFailure("Sandbox workflow journal read budget exceeded"));
					}
					const args = { length, offset: position };
					reads += 1;
					return Effect.tryPromise({
						catch: asSandboxHostError,
						try: () => bridge.call("journalRead", jsonClone(args, "Journal read arguments")),
					}).pipe(
						Effect.flatMap((response) =>
							decodeJournalReadResult(response).pipe(
								Effect.mapError((error) =>
									createFailure(
										"Sandbox workflow journal range is invalid: " + nativeString(error),
									),
								),
							),
						),
						Effect.flatMap((response) => {
							if (response.offset !== position || response.totalBytes !== journal.totalBytes) {
								return Effect.fail(
									createFailure("Sandbox workflow journal range identity mismatch"),
								);
							}
							const chunkBytes = base64DecodedLength(response.data);
							if (
								chunkBytes === 0 ||
								chunkBytes > length ||
								decodedBytes + chunkBytes > journalReads.totalBytes
							) {
								return Effect.fail(
									createFailure("Sandbox workflow journal range length is invalid"),
								);
							}
							if (!decodeBase64Into(response.data, bytes, position - start)) {
								return Effect.fail(createFailure("Sandbox bridge returned invalid base64"));
							}
							decodedBytes += chunkBytes;
							return readRange(position + chunkBytes);
						}),
					);
				});

			return readRange(start).pipe(
				Effect.flatMap(() => {
					let parsed: unknown;
					try {
						let text: string;
						try {
							text = decodeJournalText(bytes);
						} finally {
							releaseBytes(bytes);
						}
						parsed = jsonParse(text);
					} catch (error) {
						return Effect.fail(
							createFailure("Sandbox workflow journal entry is invalid: " + nativeString(error)),
						);
					}
					return decodeJournalEntry(parsed).pipe(
						Effect.mapError((error) =>
							createFailure("Sandbox workflow journal entry is invalid: " + nativeString(error)),
						),
						Effect.filterOrFail(
							(entry) => entry.request.index === index,
							() => createFailure("Sandbox workflow journal entry index mismatch"),
						),
					);
				}),
			);
		});

	return { read, length: journal.length };
};

const canonicalExecutionMetadata = (metadata: SandboxDefinitionInvocation["metadata"]) =>
	decodeExecutionMetadata({
		capabilities: metadata.capabilities,
		runtimeImports: metadata.runtimeImports,
		oauthConnectionFields: metadata.oauthConnectionFields,
		executableDependencies: metadata.executableDependencies,
		requiredPluginConfigKeys: metadata.requiredPluginConfigKeys,
		optionalPluginConfigKeys: metadata.optionalPluginConfigKeys,
	});

const createFilesystemBinding = (
	invocation: SandboxDefinitionInvocation,
	bridge: SandboxInvocationBridge,
) => {
	const grants = invocation.filesystem;
	const artifactHintFailure = (key?: string): undefined | SandboxHostError => {
		if (
			!grants ||
			(key === undefined ? !grants.artifact : !includesArray(grants.namedArtifacts, key))
		) {
			return missingGrant(
				key === undefined
					? "Sandbox artifact grant is unavailable"
					: `Sandbox named artifact grant "${key}" is unavailable`,
				key === undefined ? "readArtifactRange" : "readNamedArtifact",
			);
		}
		return undefined;
	};

	const loadRange = Effect.fnUntraced(function* (offset: number, length: number, key?: string) {
		const args = yield* Schema.decodeEffect(
			artifactReadRangeArgsSchema,
			strictOptions,
		)({ ...(key === undefined ? {} : { key }), offset, length });
		const hintFailure = artifactHintFailure(key);
		if (hintFailure) {
			return yield* Effect.fail(hintFailure);
		}
		const response = yield* Effect.tryPromise({
			catch: asSandboxHostError,
			try: () => bridge.call("artifactReadRange", jsonClone(args, "Artifact range arguments")),
		});
		const range = yield* decodeArtifactReadRangeResult(response).pipe(
			Effect.mapError((error) =>
				createFailure("Sandbox artifact range is invalid: " + nativeString(error)),
			),
		);
		if (range.offset !== offset) {
			return yield* Effect.fail(
				createFailure("Sandbox artifact range is outside its memory grant"),
			);
		}
		const byteLength = base64DecodedLength(range.data);
		const remainingBytes = range.size > offset ? range.size - offset : 0;
		if (byteLength > length || byteLength > remainingBytes) {
			return yield* Effect.fail(createFailure("Sandbox artifact range length is invalid"));
		}
		return { byteLength, data: range.data, size: range.size };
	});

	const readRange = Effect.fnUntraced(function* (offset: number, length: number, key?: string) {
		const range = yield* loadRange(offset, length, key);
		const bytes = new nativeUint8Array(range.byteLength);
		yield* decodeRangeInto(range.data, bytes, 0);
		return { bytes, size: range.size };
	});

	const readWholeArtifact = Effect.fnUntraced(function* (key?: string) {
		const first = yield* loadRange(0, MiB, key);
		if (first.size > SANDBOX_LIMITS.isolate.externalBytes) {
			return yield* Effect.fail(
				createFailure("Sandbox artifact exceeds its reserved isolate memory"),
			);
		}
		const bytes = new nativeUint8Array(first.size);
		yield* decodeRangeInto(first.data, bytes, 0);
		let offset = first.byteLength;
		while (offset < first.size) {
			const range = yield* loadRange(offset, mathMin(MiB, first.size - offset), key);
			if (range.size !== first.size || range.byteLength === 0) {
				return yield* Effect.fail(createFailure("Sandbox artifact range is incomplete"));
			}
			yield* decodeRangeInto(range.data, bytes, offset);
			offset += range.byteLength;
		}
		return bytes;
	});

	const writeScratch = Effect.fnUntraced(function* (args: typeof scratchWriteArgsSchema.Type) {
		const response = yield* Effect.tryPromise({
			catch: asSandboxHostError,
			try: () => bridge.call("scratchWrite", args),
		});
		if (response !== null) {
			const result = yield* decodeHostResult(response);
			return yield* Effect.fail(
				result.success
					? createFailure("Sandbox scratch write result is invalid")
					: createFailure(result.error, result.data),
			);
		}
		return undefined;
	});

	return {
		readArtifact: () => runFilesystemOperation(readWholeArtifact()),
		readNamedArtifact: (key: string) => runFilesystemOperation(readWholeArtifact(key)),
		readArtifactRange: (offset: number, length: number, key?: string) =>
			runFilesystemOperation(readRange(offset, length, key)),
		writeScratchChunks: (
			chunks: ReadonlyArray<{ readonly name: string; readonly contents: Uint8Array }>,
		) =>
			runFilesystemOperation(
				Effect.gen(function* () {
					if (!grants?.scratch) {
						return yield* Effect.fail(
							missingGrant("Sandbox scratch grant is unavailable", "writeScratchChunks"),
						);
					}
					const names: string[] = [];
					for (let index = 0; index < chunks.length; index += 1) {
						const chunk = chunks[index];
						if (
							chunk === undefined ||
							chunk.name.length === 0 ||
							chunk.name === "." ||
							chunk.name === ".." ||
							stringIncludes(chunk.name, "/") ||
							stringIncludes(chunk.name, "\\") ||
							stringIncludes(chunk.name, "\0") ||
							!(chunk.contents instanceof nativeUint8Array) ||
							includesArray(names, chunk.name)
						) {
							return yield* Effect.fail(
								createFailure("Sandbox scratch chunk names must be unique plain file names"),
							);
						}
						pushArray(names, chunk.name);
					}
					for (let index = 0; index < chunks.length; index += 1) {
						const chunk = chunks[index];
						if (chunk === undefined) {
							continue;
						}
						if (chunk.contents.byteLength === 0) {
							yield* writeScratch(
								yield* decodeScratchWriteArgs({
									data: "",
									offset: 0,
									final: true,
									name: chunk.name,
								}),
							);
							continue;
						}
						for (let offset = 0; offset < chunk.contents.byteLength; offset += scratchChunkBytes) {
							const end = mathMin(chunk.contents.byteLength, offset + scratchChunkBytes);
							const data = encodeBase64(uint8ArraySubarray(chunk.contents, offset, end));
							yield* writeScratch(
								yield* decodeScratchWriteArgs({
									data,
									offset,
									name: chunk.name,
									final: end === chunk.contents.byteLength,
								}),
							);
						}
					}
					return void 0;
				}),
			),
	};
};

const responseBytes = (value: unknown) => {
	const serialized = jsonStringify(value);
	return typeof serialized === "string" ? bytesOf(serialized) : Number.POSITIVE_INFINITY;
};

const sendInlineBatch = <E>(
	bridge: SandboxInvocationBridge,
	requests: unknown,
	label: string,
	bridgeError: (error: unknown) => E,
) =>
	Effect.gen(function* () {
		const batch = yield* Schema.decodeUnknownEffect(InlineBatchSchema, strictOptions)({ requests });
		if (responseBytes({ inline: batch }) + 1 > SANDBOX_LIMITS.bridge.requestBytes) {
			return null;
		}
		const rawReply = yield* Effect.try({
			catch: bridgeError,
			try: () => bridge.inlineBatch(jsonClone(batch, label)),
		});
		const reply = yield* Schema.decodeUnknownEffect(
			InlineBatchReplySchema,
			strictOptions,
		)(rawReply);
		if ("defer" in reply) {
			return null;
		}
		return reply.results;
	});

const createHost = (
	invocation: SandboxDefinitionInvocation,
	bridge: SandboxInvocationBridge,
	journal: undefined | WorkflowReplayJournal,
) => {
	const host = objectCreate(null);
	const budget: SandboxHostCallBudget = { http: 0, total: 0 };
	const callHost = (name: string, args: ReadonlyArray<unknown>) => {
		const budgetError = chargeHostCall(budget, name);
		if (budgetError) {
			return Effect.fail(budgetError);
		}
		let jsonArgs: JsonValue;
		try {
			jsonArgs = jsonClone(args, name + " arguments");
		} catch (error) {
			return Effect.fail(asSandboxHostError(error));
		}
		if (responseBytes({ args: jsonArgs }) > SANDBOX_LIMITS.bridge.requestBytes) {
			return Effect.fail(
				createFailure(
					"Sandbox bridge request exceeds " + SANDBOX_LIMITS.bridge.requestBytes + " UTF-8 bytes",
				),
			);
		}
		return Effect.tryPromise({
			catch: asSandboxHostError,
			try: () => bridge.call(name, jsonArgs),
		}).pipe(
			Effect.flatMap((response) => {
				if (responseBytes(response) > SANDBOX_LIMITS.bridge.responseBytes) {
					return Effect.fail(
						createFailure(
							"Sandbox bridge response exceeds " +
								SANDBOX_LIMITS.bridge.responseBytes +
								" UTF-8 bytes",
						),
					);
				}
				return decodeHostResult(response).pipe(Effect.mapError(asSandboxHostError));
			}),
			Effect.flatMap((result) =>
				result.success
					? Effect.succeed(result.data)
					: Effect.fail(createFailure(result.error, result.data)),
			),
		);
	};

	if (journal) {
		host["checkpoint"] = invocation.checkpoint;
		host["replayJournal"] = () => Effect.succeed(journal);
	}
	for (let index = 0; index < invocation.apiFunctions.length; index += 1) {
		const name = invocation.apiFunctions[index];
		if (name === undefined || name === "replayJournal") {
			continue;
		}
		host[name] = (...args: unknown[]) => callHost(name, args);
	}
	return host;
};

type DurableCall = {
	started: boolean;
	settled: boolean;
	readonly request: Schema.Schema.Type<typeof workflowDurableCallRequestSchema>;
};

const createDurableHost = (
	invocation: SandboxDefinitionInvocation,
	executionMetadata: Schema.Schema.Type<typeof SandboxExecutionMetadata>,
	bridge: SandboxInvocationBridge,
	journal: WorkflowReplayJournal,
) => {
	const transportHost = createHost(invocation, bridge, journal);
	const requests: Array<Schema.Schema.Type<typeof workflowDurableCallRequestSchema>> = [];
	const calls: DurableCall[] = [];
	const inlineValues: Array<JsonValue | undefined> = [];
	const inlineCapabilities = invocation.inlineDurableCapabilities ?? [];
	const budget: SandboxHostCallBudget = { http: 0, total: 0 };
	let pendingObserved = false;
	let settledJournalLength = journal.length;

	const settleInline = () =>
		Effect.suspend(() => {
			const batch = sliceArray(requests, settledJournalLength);
			if (batch.length === 0) {
				return Effect.succeed(false);
			}
			const inlineRequests: Array<Schema.Schema.Type<typeof workflowHostRequestSchema>> = [];
			for (let index = 0; index < batch.length; index += 1) {
				const request = batch[index];
				if (
					request?.kind !== "host" ||
					!includesArray(inlineCapabilities, request.args.capability)
				) {
					return Effect.succeed(false);
				}
				pushArray(inlineRequests, request);
			}
			return sendInlineBatch(
				bridge,
				inlineRequests,
				"Sandbox inline durable batch",
				(error: unknown) => error,
			).pipe(
				Effect.orDie,
				Effect.flatMap((results) => {
					if (results === null) {
						return Effect.succeed(false);
					}
					if (results.length !== inlineRequests.length) {
						return Effect.die(
							new nativeError("Sandbox inline durable results do not match the batch"),
						);
					}
					for (let offset = 0; offset < inlineRequests.length; offset += 1) {
						const result = results[offset];
						if (result !== undefined) {
							inlineValues[settledJournalLength + offset] = result;
						}
					}
					settledJournalLength += inlineRequests.length;
					return Effect.succeed(true);
				}),
			);
		});

	const register = <Output extends Schema.ConstraintDecoder<unknown>>(
		requestValue: unknown,
		index: number,
		output?: Output,
	): Effect.Effect<unknown, unknown, Output["DecodingServices"]> => {
		if (pendingObserved) {
			return Effect.interrupt;
		}
		const decodedRequest = Schema.decodeUnknownResult(
			workflowDurableCallRequestSchema,
			strictOptions,
		)(requestValue);
		if (decodedRequest._tag === "Failure") {
			return Effect.fail(decodedRequest.failure);
		}
		const request = decodedRequest.success;
		const call: DurableCall = { request, started: false, settled: false };
		pushArray(calls, call);
		pushArray(requests, request);
		return Effect.gen(function* () {
			call.started = true;
			let value: JsonValue | undefined;
			if (index < journal.length) {
				const entry = yield* journal.read(index);
				if (stableJson(entry.request) !== stableJson(request)) {
					return yield* Effect.fail(
						createFailure("Sandbox durable journal identity mismatch at index " + index),
					);
				}
				value = entry.value;
			} else {
				value = inlineValues[index];
				if (value === undefined) {
					yield* settleInline();
					value = inlineValues[index];
				}
			}
			if (value === undefined) {
				pendingObserved = true;
				call.settled = true;
				yield* Effect.yieldNow;
				return yield* Effect.interrupt;
			}
			const result = yield* decodeDurableResult(value).pipe(
				Effect.mapError((error) =>
					createFailure("Recorded sandbox durable result is invalid: " + nativeString(error)),
				),
			);
			call.settled = true;
			if (result.state === "failure") {
				return yield* Effect.fail(result.error);
			}
			if (!output) {
				return result.value;
			}
			return yield* Schema.decodeEffect(output)(result.value).pipe(
				Effect.mapError((error) =>
					createFailure("Recorded workflow child output is invalid: " + nativeString(error)),
				),
			);
		});
	};

	const host = objectCreate(null);
	for (let index = 0; index < executionMetadata.capabilities.length; index += 1) {
		const name = executionMetadata.capabilities[index];
		if (name === undefined || name === "artifact-read" || name === "scratch") {
			continue;
		}
		if (name === "log" || name === "span") {
			const diagnostic = transportHost[name];
			if (typeof diagnostic === "function") {
				host[name] = diagnostic;
			}
			continue;
		}
		host[name] = (...args: unknown[]) => {
			const budgetError = chargeHostCall(budget, name);
			if (budgetError) {
				return Effect.fail(budgetError);
			}
			const requestIndex = requests.length;
			return register(
				{
					name,
					kind: "host",
					index: requestIndex,
					args: { capability: name, args: jsonClone(args, name + " arguments") },
				},
				requestIndex,
			);
		};
	}
	objectDefineProperty(host, "executeWorkflow", {
		value: (name: unknown, reference: unknown, input: unknown) => {
			if (typeof name !== "string" || name.length === 0 || !isDurableWorkflowReference(reference)) {
				return Effect.fail(
					createFailure("executeWorkflow requires a name and workflow reference", {
						operation: "executeWorkflow",
						code: "invalid-executable-target",
					}),
				);
			}
			const decodedInput = Schema.decodeUnknownResult(reference.input, strictOptions)(input);
			if (decodedInput._tag === "Failure") {
				return Effect.fail(
					createFailure("executeWorkflow input is invalid: " + nativeString(decodedInput.failure)),
				);
			}
			const budgetError = chargeHostCall(budget, "executeWorkflow");
			if (budgetError) {
				return Effect.fail(budgetError);
			}
			const index = requests.length;
			return register(
				{
					name,
					index,
					kind: "workflow-child",
					args: {
						workflowSlug: reference.workflowSlug,
						input: jsonClone(decodedInput.success, "executeWorkflow input"),
					},
				},
				index,
				reference.output,
			);
		},
	});

	return {
		host,
		requests,
		journalLength: journal.length,
		isPending: () => pendingObserved,
		detachedError: () =>
			someArray(calls, (call: DurableCall) => !call.started || !call.settled)
				? "Sandbox body returned with detached or in-flight durable host work"
				: undefined,
		settledRequests: () => {
			const settled: Array<Schema.Schema.Type<typeof workflowDurableCallRequestSchema>> = [];
			for (let index = 0; index < settledJournalLength; index += 1) {
				const request = requests[index];
				if (request !== undefined) {
					pushArray(settled, request);
				}
			}
			return settled;
		},
		startedRequests: () => {
			const started: Array<Schema.Schema.Type<typeof workflowDurableCallRequestSchema>> = [];
			for (let index = 0; index < calls.length; index += 1) {
				const call = calls[index];
				if (call === undefined || !call.started) {
					break;
				}
				pushArray(started, call.request);
			}
			return started;
		},
	};
};

const isDurableWorkflowReference = (value: unknown): value is DurableWorkflowReference => {
	if (!isRecord(value)) {
		return false;
	}
	const workflowSlug = value["workflowSlug"];
	return (
		typeof workflowSlug === "string" &&
		workflowSlug.length > 0 &&
		Schema.isSchema(value["input"]) &&
		Schema.isSchema(value["output"])
	);
};

const executeDefinition = Effect.fnUntraced(function* (
	definitionValue: unknown,
	invocation: SandboxDefinitionInvocation,
	metadata: Schema.Schema.Type<typeof SandboxExecutionMetadata>,
	bridge: SandboxInvocationBridge,
	journal: undefined | WorkflowReplayJournal,
	setPhase: (phase: SandboxRunnerPhase) => void,
) {
	if (!isRecord(definitionValue)) {
		return yield* Effect.fail({
			phase: "load",
			error: "Compiled sandbox module must have a default definition export",
		} satisfies RunnerPhaseFailure);
	}
	if (!isSandboxDefinition(definitionValue)) {
		return yield* Effect.fail({
			phase: "load",
			error: "Compiled sandbox module has an invalid script definition",
		} satisfies RunnerPhaseFailure);
	}
	const manifest = yield* decodeManifest(definitionValue.manifest).pipe(
		Effect.mapError(
			(error) =>
				({
					phase: "load",
					error: "Compiled sandbox manifest is invalid: " + nativeString(error),
				}) satisfies RunnerPhaseFailure,
		),
	);
	if (!manifestsMatch(manifest, invocation.metadata)) {
		return yield* Effect.fail({
			phase: "load",
			error: "Compiled sandbox manifest does not match persisted metadata",
		} satisfies RunnerPhaseFailure);
	}

	setPhase("input");
	let selected: { readonly input: JsonValue; readonly execution: SandboxExecution };
	if (manifest.kind === "provider" && "operations" in definitionValue) {
		selected = yield* selectProviderOperation(
			definitionValue.operations,
			manifest.providerOperations,
			invocation.context,
		);
	} else if (manifest.kind !== "provider" && isSandboxExecution(definitionValue)) {
		selected = { input: invocation.context, execution: definitionValue };
	} else {
		return yield* Effect.fail({
			phase: "load",
			error: "Compiled sandbox module has an invalid script definition",
		} satisfies RunnerPhaseFailure);
	}
	const definition = selected.execution;
	// Callers send JSON matching the published JSON Schema, which permits null for optional keys.
	const parsedInput = yield* Schema.decodeEffect(Schema.toCodecJson(definition.input))(
		selected.input,
	).pipe(
		Effect.mapError(
			(error) =>
				({
					phase: "input",
					error: "Definition input validation failed: " + nativeString(error),
				}) satisfies RunnerPhaseFailure,
		),
	);

	setPhase("execute");
	let durable: undefined | ReturnType<typeof createDurableHost>;
	if (invocation.workflowExecutionId !== undefined && manifest.kind !== "workflow") {
		if (!journal) {
			return yield* Effect.fail({
				phase: "input",
				error: "Sandbox workflow journal is unavailable",
			} satisfies RunnerPhaseFailure);
		}
		durable = createDurableHost(invocation, metadata, bridge, journal);
	}
	const host = durable?.host ?? createHost(invocation, bridge, journal);
	const execution = yield* Effect.try({
		catch: (error) => ({ error, phase: "execute" }) satisfies RunnerPhaseFailure,
		try: () =>
			definition.run(parsedInput, host, {
				metadata: invocation.metadata,
				startedAt: invocation.startedAt,
				sandboxScriptId: invocation.scriptId,
			}),
	});
	if (!Effect.isEffect(execution)) {
		return yield* Effect.fail({
			phase: "execute",
			error: "Sandbox definition must return an Effect",
		} satisfies RunnerPhaseFailure);
	}
	const millis = nativeDateParse(invocation.startedAt);
	if (!numberIsFinite(millis)) {
		return yield* Effect.fail({
			phase: "input",
			error: "Sandbox invocation startedAt is invalid",
		} satisfies RunnerPhaseFailure);
	}
	const nanos = nativeBigInt(millis) * 1_000_000n;
	const clock = yield* Clock.Clock;
	const capturedExit = yield* Effect.exit(
		Effect.match(execution, {
			onSuccess: (value) => ({ value, success: true as const }),
			onFailure: (error) => ({ error, success: false as const }),
		}).pipe(
			Effect.provideService(Clock.Clock, {
				currentTimeNanosUnsafe: () => nanos,
				currentTimeMillisUnsafe: () => millis,
				currentTimeNanos: Effect.succeed(nanos),
				currentTimeMillis: Effect.succeed(millis),
				sleep: (duration) => clock.sleep(duration),
				monotonicTimeNanos: clock.monotonicTimeNanos,
				monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
			}),
		),
	);

	if (durable?.isPending()) {
		return { state: "pending", requests: durable.requests, journalLength: durable.journalLength };
	}
	const outcome = yield* capturedExit;
	const validateOutput =
		manifest.kind === "operation"
			? Schema.encodeUnknownEffect(definition.output)
			: Schema.decodeUnknownEffect(definition.output);

	if (durable) {
		// A failure can stop sibling calls before they start; any already settled in a batch still ran.
		if (!outcome.success) {
			const data = boundaryReasonOfError(outcome.error);
			return {
				state: "failed",
				...(data ? { data } : {}),
				error: errorMessage(outcome.error),
				requests: durable.settledRequests(),
				journalLength: durable.journalLength,
				kind: hostFailureKind(outcome.error) ?? "script-failure",
			};
		}
		const detachedError = durable.detachedError();
		if (detachedError) {
			return {
				state: "failed",
				error: detachedError,
				kind: "script-failure",
				requests: durable.startedRequests(),
				journalLength: durable.journalLength,
			};
		}
		setPhase("output");
		const validatedOutput = validateOutput(outcome.value).pipe(
			Effect.flatMap((output) =>
				Effect.try({
					try: () => jsonClone(output, "Definition output"),
					catch: (error) =>
						createFailure("Definition output validation failed: " + nativeString(error)),
				}),
			),
		);
		const outputResult = yield* Effect.match(validatedOutput, {
			onSuccess: (value) => ({ value, success: true as const }),
			onFailure: (error) => ({ error, success: false as const }),
		});
		if (!outputResult.success) {
			return {
				state: "failed",
				kind: "invalid-output",
				requests: durable.requests,
				journalLength: durable.journalLength,
				error: errorMessage(outputResult.error),
			};
		}
		return {
			state: "completed",
			requests: durable.requests,
			output: outputResult.value,
			journalLength: durable.journalLength,
		};
	}

	if (!outcome.success) {
		const kind = hostFailureKind(outcome.error);
		return yield* Effect.fail({
			phase: "execute",
			error: outcome.error,
			...(kind === undefined ? {} : { kind }),
		} satisfies RunnerPhaseFailure);
	}
	setPhase("output");
	return yield* validateOutput(outcome.value).pipe(
		Effect.mapError(
			(error) =>
				({
					phase: "output",
					error: "Definition output validation failed: " + nativeString(error),
				}) satisfies RunnerPhaseFailure,
		),
	);
});

const serializeResponse = Effect.fnUntraced(function* (response: SandboxInvocationResponse) {
	const serialized = jsonStringify(yield* decodeInvocationResponse(response));
	if (typeof serialized !== "string") {
		return yield* Effect.die(
			new nativeError("Sandbox invocation response is not JSON-serializable"),
		);
	}
	return serialized;
});

type ConsoleMethods = Record<(typeof consoleMethods)[number], (...args: unknown[]) => void>;

type InvocationState = {
	phase: SandboxRunnerPhase;
	logs: SandboxLogCollector;
	readonly startedAt: number;
	invocation?: SandboxInvocation;
	restoreGuardedGlobals?: () => void;
	readonly previousConsole: ConsoleMethods;
};

const installConsole = (methods: ConsoleMethods) => {
	for (let index = 0; index < consoleMethods.length; index += 1) {
		const name = consoleMethods[index];
		if (name !== undefined) {
			console[name] = methods[name];
		}
	}
};

const isRunnerPhase = (
	value: Record<string, unknown>,
): value is RunnerPhaseFailure & Record<string, unknown> => {
	if (
		(value["phase"] !== "load" &&
			value["phase"] !== "input" &&
			value["phase"] !== "execute" &&
			value["phase"] !== "output") ||
		!hasOwn(value, "error")
	) {
		return false;
	}
	if (!hasOwn(value, "kind")) {
		return true;
	}
	return Schema.decodeUnknownResult(SandboxFailureKind)(value["kind"])._tag === "Success";
};

const failureResponse = (error: unknown, state: InvocationState, specifier: string) => {
	const phaseFailure = isRecord(error) && isRunnerPhase(error) ? error : undefined;
	const phase = phaseFailure?.phase ?? state.phase;
	const runnerError = executionError(
		phaseFailure?.error ?? error,
		phase,
		state.invocation,
		specifier,
		phaseFailure?.kind ?? phaseFailureKinds[phase],
	);
	return serializeResponse({
		success: false,
		error: runnerError,
		logs: state.logs.logs,
		timing: { executionMs: performanceNow() - state.startedAt },
	}).pipe(
		Effect.catchCause(() =>
			Effect.succeed(
				'{"success":false,"logs":[],"error":' +
					jsonStringify(runnerError) +
					',"timing":{"executionMs":0}}',
			),
		),
	);
};

const completedResponse = Effect.fnUntraced(function* (
	state: InvocationState,
	value: unknown,
	label: string,
	limitBytes: number,
) {
	const jsonValue = yield* decodeJsonValue(value ?? null).pipe(
		Effect.mapError((error) => ({ error, phase: "output" }) satisfies RunnerPhaseFailure),
	);
	const serializedValue = jsonStringify(jsonValue);
	if (typeof serializedValue !== "string") {
		return yield* Effect.fail({
			phase: "output",
			error: "Sandbox " + label + " result is not JSON-serializable",
		} satisfies RunnerPhaseFailure);
	}
	if (bytesOf(serializedValue) > limitBytes) {
		return yield* Effect.fail({
			phase: "output",
			error: "Sandbox " + label + " result exceeds " + limitBytes + " UTF-8 bytes",
		} satisfies RunnerPhaseFailure);
	}
	return yield* serializeResponse({
		success: true,
		value: jsonValue,
		logs: state.logs.logs,
		timing: { executionMs: performanceNow() - state.startedAt },
	});
});

/** Evaluates a module with no host API and returns what its default export declares. */
const runDeclaration = Effect.fnUntraced(function* (
	state: InvocationState,
	specifier: string,
	invocation: SandboxInvocation,
) {
	disableCodeGeneration();
	state.phase = "load";
	approvedDependencyRuntime.configure(invocation);
	state.restoreGuardedGlobals = installDeclarationDeterminismGuard();
	const module = yield* importCompiledModule(specifier);
	const defaultExport =
		typeof module === "object" && module !== null && "default" in module
			? module.default
			: undefined;
	state.phase = "execute";
	const fragment = yield* Effect.try({
		try: () => declarationFragment(defaultExport),
		catch: (error) => ({ error, phase: "execute" }) satisfies RunnerPhaseFailure,
	});
	state.restoreGuardedGlobals();
	state.phase = "output";
	return yield* completedResponse(
		state,
		fragment,
		"declaration",
		SANDBOX_LIMITS.execution.declarationResultBytes,
	);
});

const runInvocation = Effect.fnUntraced(function* (
	state: InvocationState,
	specifier: string,
	input: string,
	bridge: SandboxInvocationBridge,
) {
	if (bytesOf(input) > maxInvocationBytes) {
		return yield* Effect.fail({
			phase: "input",
			error: "Sandbox runner request exceeds " + maxInvocationBytes + " UTF-8 bytes",
		} satisfies RunnerPhaseFailure);
	}
	const invocation = yield* decodeInvocation(input).pipe(
		Effect.mapError((error) => ({ error, phase: "input" }) satisfies RunnerPhaseFailure),
	);
	state.invocation = invocation;
	state.logs = createLogCollector();
	installConsole(state.logs.console);
	if (invocation.mode === "declaration") {
		return yield* runDeclaration(state, specifier, invocation);
	}
	filesystemBinding = createFilesystemBinding(invocation, bridge);
	disableCodeGeneration();
	state.phase = "load";
	approvedDependencyRuntime.configure(invocation);
	const metadata = yield* canonicalExecutionMetadata(invocation.metadata).pipe(
		Effect.mapError((error) => ({ error, phase: "load" }) satisfies RunnerPhaseFailure),
	);
	const journal = createLazyJournalReader(invocation, bridge);
	if (invocation.workflowExecutionId !== undefined || invocation.metadata.kind === "workflow") {
		state.restoreGuardedGlobals = installWorkflowDeterminismGuard();
	}
	const module = yield* importCompiledModule(specifier);
	const value = yield* executeDefinition(
		typeof module === "object" && module !== null && "default" in module
			? module.default
			: undefined,
		invocation,
		metadata,
		bridge,
		journal,
		(phase) => {
			state.phase = phase;
		},
	);
	state.phase = "output";
	return yield* completedResponse(state, value, "definition", SANDBOX_LIMITS.execution.resultBytes);
});

// @effect-diagnostics-next-line asyncFunction:off -- The native isolate entrypoint returns a Promise by contract.
const executeSandboxInvocation = async (
	specifier: string,
	input: string,
	bridge: SandboxInvocationBridge,
): Promise<string> => {
	const state: InvocationState = {
		phase: "input",
		startedAt: performanceNow(),
		logs: {
			logs: [],
			console: { log: () => {}, info: () => {}, warn: () => {}, debug: () => {}, error: () => {} },
		},
		previousConsole: {
			log: console.log,
			info: console.info,
			warn: console.warn,
			debug: console.debug,
			error: console.error,
		},
	};
	try {
		return await Effect.runPromise(
			runInvocation(state, specifier, input, bridge).pipe(
				Effect.catch((error) => failureResponse(error, state, specifier)),
			),
		);
	} catch (error) {
		return await Effect.runPromise(failureResponse(error, state, specifier));
	} finally {
		filesystemBinding = undefined;
		state.restoreGuardedGlobals?.();
		installConsole(state.previousConsole);
	}
};

objectDefineProperty(globalThis, "__ryotDefinitionRunner", {
	configurable: true,
	value: executeSandboxInvocation,
});

sealPrimordials();
