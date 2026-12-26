import type { ChangeSet } from "@ryot-io/contract/modules/changes/change-set";
import type { PluginImportSource } from "@ryot-io/contract/modules/plugins/manifest/import-sources";
import type { PluginIntegrationProvider } from "@ryot-io/contract/modules/plugins/manifest/integrations";
import { boundaryReasonOfError } from "@ryot-io/contract/modules/scripts/boundary-reason";
import type { SANDBOX_FAILURE_KINDS } from "@ryot-io/contract/modules/scripts/wire";
import { JsonValue } from "@ryot-io/contract/schema/json";
import { Effect as RuntimeEffect, Schema } from "@ryot-io/plugin-kit/effect";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";

import type { ExecutionMetadata, SandboxManifest } from "./core/script-manifest";
import { type DefinitionIdentity, SANDBOX_SCRIPT_DEFINITION } from "./driver";
import type { SandboxHostError } from "./wire";
import {
	type WorkflowDurableCallRequest,
	type WorkflowReplayEnvelope,
	workflowReplayEnvelopeSchema,
	type WorkflowReplayHost,
	type WorkflowReplayJournal,
} from "./workflow/protocol";
import type { OperationReference, WorkflowReference } from "./workflow/references";

const pending = Symbol("workflow-durable-call-pending");

/** An import source whose runs this workflow executes. */
export type WorkflowImportSource = Omit<PluginImportSource, "workflowSlug">;

export type WorkflowStepFailure =
	typeof pending | SandboxHostError | Schema.SchemaError | WorkflowJournalMismatchError;

/** A yank, sink or browser integration provider whose runs this workflow executes. */
export type WorkflowIntegrationProvider = WithoutScriptSlug<
	Exclude<PluginIntegrationProvider, { readonly lot: "push" }>
>;

export type WorkflowDefinition<Input extends Schema.Codec<unknown, unknown>> = DefinitionIdentity &
	WorkflowSources & {
		readonly input: Input;
		readonly manifest: WorkflowManifest;
		readonly output: typeof workflowReplayEnvelopeSchema;
		readonly definitionType: typeof SANDBOX_SCRIPT_DEFINITION;
		readonly run: (
			input: Input["Type"],
			host: WorkflowReplayHost,
			execution: ExecutionMetadata,
		) => RuntimeEffect.Effect<WorkflowReplayEnvelope, SandboxHostError>;
	};

export type WorkflowStep = {
	readonly child: <
		Input extends Schema.Constraint,
		Output extends Schema.ConstraintDecoder<unknown>,
	>(
		name: string,
		reference: WorkflowReference<Input, Output>,
		input: Input["Type"],
	) => RuntimeEffect.Effect<Output["Type"], WorkflowStepFailure>;
	readonly activity: <
		Input extends Schema.ConstraintEncoder<unknown>,
		Output extends Schema.ConstraintDecoder<unknown>,
	>(
		name: string,
		reference: OperationReference<Input, Output>,
		input: Input["Type"],
	) => RuntimeEffect.Effect<Output["Type"], WorkflowStepFailure>;
};

type WorkflowManifest = Extract<SandboxManifest, { readonly kind: "workflow" }>;

type WithoutScriptSlug<Provider> = Provider extends unknown ? Omit<Provider, "scriptSlug"> : never;

type WorkflowSources = {
	readonly importSources?: ReadonlyArray<WorkflowImportSource>;
	readonly integrationProviders?: ReadonlyArray<WorkflowIntegrationProvider>;
};

type WorkflowExecution<
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.ConstraintDecoder<unknown>,
	Failure,
	Checkpoint extends Schema.ConstraintDecoder<unknown>,
> = DefinitionIdentity &
	WorkflowSources & {
		readonly input: Input;
		readonly output: Output;
		readonly checkpoint?: Checkpoint;
		readonly run: (
			input: Input["Type"],
			step: WorkflowStep & {
				readonly save: (
					checkpoint: Checkpoint["Type"],
					changes?: ChangeSet,
				) => RuntimeEffect.Effect<never, unknown>;
			},
			checkpoint: null | Checkpoint["Type"],
			execution: ExecutionMetadata,
		) => RuntimeEffect.Effect<
			{ readonly changes?: ChangeSet; readonly output: Output["Type"] },
			Failure
		>;
	};

class WorkflowJournalMismatchError extends Schema.TaggedError<
	WorkflowJournalMismatchError,
	{ readonly brand: unique symbol }
>()("WorkflowJournalMismatchError", { message: Schema.String }) {}

// A host call that may already have reached an external system reports `external-uncertain` so the
// kernel refuses to auto-retry it unless the hook declared run-ID idempotency.
const workflowFailureKind = (error: unknown): (typeof SANDBOX_FAILURE_KINDS)[number] => {
	if (typeof error !== "object" || error === null || !("data" in error)) {
		return "script-failure";
	}
	const data: unknown = error.data;
	return typeof data === "object" &&
		data !== null &&
		"code" in data &&
		data.code === "external-uncertain"
		? "external-uncertain"
		: "script-failure";
};

const boundaryData = (error: unknown) => {
	const data = boundaryReasonOfError(error);
	return data ? { data } : {};
};

const stableJson = (value: unknown): string => {
	if (Array.isArray(value)) {
		return `[${value.map(stableJson).join(",")}]`;
	}
	if (value !== null && typeof value === "object") {
		return `{${Object.entries(value)
			.sort(([left], [right]) => compareCodeUnits(left, right))
			.map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
			.join(",")}}`;
	}
	return JSON.stringify(value);
};

const makeWorkflowStep = (
	journal: WorkflowReplayJournal,
	requests: WorkflowDurableCallRequest[],
): WorkflowStep => {
	const resolve = <Output extends Schema.ConstraintDecoder<unknown>>(
		request: WorkflowDurableCallRequest,
		output: Output,
	): RuntimeEffect.Effect<Output["Type"], WorkflowStepFailure> => {
		return RuntimeEffect.gen(function* () {
			if (request.index >= journal.length) {
				return yield* RuntimeEffect.fail(pending);
			}
			return yield* journal
				.read(request.index)
				.pipe(
					RuntimeEffect.flatMap(
						(entry): RuntimeEffect.Effect<Output["Type"], WorkflowStepFailure> =>
							stableJson(entry.request) !== stableJson(request)
								? RuntimeEffect.fail(
										new WorkflowJournalMismatchError({
											message: `Sandbox workflow journal identity mismatch at index ${request.index}`,
										}),
									)
								: Schema.decodeEffect(output)(entry.value),
					),
				);
		});
	};
	const register = <Output extends Schema.ConstraintDecoder<unknown>>(
		request: WorkflowDurableCallRequest,
		output: Output,
	) => {
		requests.push(request);
		return resolve(request, output);
	};

	return {
		child: (name, reference, input) => {
			const decoded = Schema.decodeUnknownResult(JsonValue)(input);
			if (decoded._tag === "Failure") {
				return RuntimeEffect.fail(decoded.failure);
			}
			return register(
				{
					name,
					kind: "child",
					index: requests.length,
					args: { input: decoded.success, workflowSlug: reference.workflowSlug },
				},
				reference.output,
			);
		},
		activity: (name, reference, input) => {
			const payload = Schema.encodeResult(Schema.toCodecJson(reference.input))(input);
			if (payload._tag === "Failure") {
				return RuntimeEffect.fail(payload.failure);
			}
			return register(
				{
					name,
					kind: "activity",
					index: requests.length,
					args: { input: payload.success, scriptSlug: reference.operationSlug },
				},
				Schema.toCodecJson(reference.output),
			);
		},
	};
};

export const defineWorkflow = <
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.ConstraintDecoder<unknown>,
	Failure,
	Checkpoint extends Schema.ConstraintDecoder<unknown> = typeof Schema.Never,
>(
	definition: WorkflowExecution<Input, Output, Failure, Checkpoint>,
): WorkflowDefinition<Input> => ({
	...definition,
	output: workflowReplayEnvelopeSchema,
	definitionType: SANDBOX_SCRIPT_DEFINITION,
	manifest: { kind: "workflow", slug: definition.slug, name: definition.name },
	run: (input, host, execution) => {
		const requests: WorkflowDurableCallRequest[] = [];
		const saved = Symbol("checkpoint");
		let nextCheckpoint: unknown;
		let checkpointChanges: undefined | ChangeSet;
		return host.replayJournal().pipe(
			RuntimeEffect.flatMap((journal) => {
				const replayIdentity = { journalLength: journal.length };
				const checkpoint: RuntimeEffect.Effect<null | Checkpoint["Type"], Schema.SchemaError> =
					definition.checkpoint && host.checkpoint !== undefined
						? Schema.decodeEffect(definition.checkpoint)(host.checkpoint)
						: RuntimeEffect.succeed(null);
				return checkpoint.pipe(
					RuntimeEffect.flatMap((state) =>
						definition.run(
							input,
							{
								...makeWorkflowStep(journal, requests),
								save: (value, changes) => {
									nextCheckpoint = value;
									checkpointChanges = changes;
									return RuntimeEffect.fail(saved);
								},
							},
							state,
							execution,
						),
					),
					RuntimeEffect.flatMap(({ output, changes }) =>
						Schema.decodeUnknownEffect(definition.output)(output).pipe(
							RuntimeEffect.flatMap(Schema.decodeUnknownEffect(JsonValue)),
							RuntimeEffect.map((json) => ({
								requests,
								output: json,
								...replayIdentity,
								state: "completed" as const,
								...(changes === undefined ? {} : { changes }),
							})),
						),
					),
					RuntimeEffect.catch(
						(error): RuntimeEffect.Effect<WorkflowReplayEnvelope, SandboxHostError> =>
							error === saved && definition.checkpoint
								? Schema.decodeUnknownEffect(definition.checkpoint)(nextCheckpoint).pipe(
										RuntimeEffect.flatMap(Schema.decodeUnknownEffect(JsonValue)),
										RuntimeEffect.mapBoth({
											onFailure: (failure) => ({ message: String(failure) }),
											onSuccess: (value) => ({
												requests,
												checkpoint: value,
												...replayIdentity,
												state: "checkpoint" as const,
												...(checkpointChanges === undefined ? {} : { changes: checkpointChanges }),
											}),
										}),
									)
								: RuntimeEffect.succeed(
										error === pending
											? { requests, ...replayIdentity, state: "pending" as const }
											: {
													requests,
													...replayIdentity,
													state: "failed" as const,
													...boundaryData(error),
													kind: workflowFailureKind(error),
													error:
														!(error instanceof Error) &&
														typeof error === "object" &&
														error !== null &&
														"message" in error &&
														typeof error.message === "string"
															? error.message
															: String(error),
												},
									),
					),
				);
			}),
		);
	},
});

export const Effect = {
	as: RuntimeEffect.as,
	all: RuntimeEffect.all,
	gen: RuntimeEffect.gen,
	fail: RuntimeEffect.fail,
	succeed: RuntimeEffect.succeed,
};
export type { WorkflowReference, OperationReference } from "./workflow/references";
export {
	selectExecutable,
	defineWorkflowReference,
	defineOperationReference,
	defineExecutableAlternatives,
} from "./workflow/references";
