import {
	CommitConflictCode,
	OutputWithChanges,
} from "@ryot-io/contract/modules/changes/change-set";
import type { PluginOperationPublic } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import { LocalMessage } from "@ryot-io/i18n/message";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import type { OperationContract } from "@ryot-io/plugin-kit/operations";

import type { SandboxManifest } from "./core/script-manifest";
import {
	type DefinitionIdentity,
	type GenericScriptDefinition,
	SANDBOX_SCRIPT_DEFINITION,
} from "./driver";

type OperationManifest = Extract<SandboxManifest, { readonly kind: "operation" }>;

type ResultWithChanges<Output extends Schema.Codec<unknown, unknown>> = ReturnType<
	typeof OutputWithChanges<Schema.toCodecJson<Output>>
>;

type OperationRun<
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.Codec<unknown, unknown>,
	Failure,
> = GenericScriptDefinition<OperationManifest, Input, ResultWithChanges<Output>, Failure>["run"];

/**
 * An operation: its run returns `{ output, changes? }`, and the kernel commits `changes` once. With
 * `public`, clients and the assistant can call it; without, only workflows call it, with
 * `step.activity`.
 */
export const defineOperation = <
	Input extends Schema.Codec<unknown, unknown>,
	Output extends Schema.Codec<unknown, unknown>,
	Failure,
	Run extends OperationRun<Input, Output, Failure>,
>(
	definition: { readonly run: Run; readonly name: string } & (
		| {
				readonly slug: string;
				readonly input: Input;
				readonly public?: never;
				readonly output: Output;
				readonly contract?: never;
		  }
		| {
				readonly slug?: never;
				readonly input?: never;
				readonly output?: never;
				readonly public: PluginOperationPublic;
				readonly contract: OperationContract<Input, Output>;
		  }
	),
): DefinitionIdentity & {
	readonly run: Run;
	readonly public?: PluginOperationPublic;
	readonly contract?: OperationContract<Input, Output>;
} & Omit<
		GenericScriptDefinition<
			OperationManifest,
			Input,
			ResultWithChanges<Output>,
			Effect.Error<ReturnType<Run>>
		>,
		"run"
	> => {
	const { run, name, contract } = definition;
	const {
		input,
		output,
		operationSlug: slug,
	} = contract ?? {
		input: definition.input,
		output: definition.output,
		operationSlug: definition.slug,
	};
	return {
		run,
		name,
		slug,
		input,
		output: OutputWithChanges(Schema.toCodecJson(output)),
		...(contract === undefined ? {} : { contract, public: definition.public }),
		definitionType: SANDBOX_SCRIPT_DEFINITION,
		manifest: { slug, name, kind: "operation" },
	};
};

/**
 * A refusal the user sees. `reason` is a message from the plugin's own catalog; the kernel stamps
 * the plugin's namespace, so it cannot name another catalog.
 */
export class OperationRejectedError extends Schema.TaggedError<
	OperationRejectedError,
	{ readonly brand: unique symbol }
>()("OperationRejectedError", { reason: LocalMessage }) {
	readonly data = { reason: this.reason, code: "operation-rejected" } as const;
}

export const reject = (reason: LocalMessage) => Effect.fail(new OperationRejectedError({ reason }));

/**
 * The baseline an operation read is gone or no longer matches what it read before. It reaches the
 * caller as the HTTP 409 `changes-conflict` the commit of stale changes raises, with `conflict`.
 */
export class StaleBaselineError extends Schema.TaggedError<
	StaleBaselineError,
	{ readonly brand: unique symbol }
>()("StaleBaselineError", { conflict: CommitConflictCode }) {
	readonly data = { conflict: this.conflict, code: "changes-conflict" } as const;
}
