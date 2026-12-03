import {
	CommitConflictCode,
	OutputWithChanges,
} from "@ryot-app/contract/modules/changes/change-set";
import type { PluginOperationPublic } from "@ryot-app/contract/modules/plugins/manifest";
import { LocalMessage } from "@ryot-app/i18n/message";
import { Effect, Schema } from "@ryot-app/plugin-backend-sdk/effect";

import type { SandboxManifest } from "./core/script-manifest";
import {
	type DefinitionIdentity,
	type GenericScriptDefinition,
	SANDBOX_SCRIPT_DEFINITION,
} from "./driver";

type OperationManifest = Extract<SandboxManifest, { readonly kind: "operation" }>;

type ResultWithChanges<Output extends Schema.Codec<unknown, unknown>> = ReturnType<
	typeof OutputWithChanges<Output>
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
	definition: DefinitionIdentity & {
		readonly run: Run;
		readonly input: Input;
		readonly output: Output;
		readonly public?: PluginOperationPublic;
	},
): DefinitionIdentity & { readonly run: Run; readonly public?: PluginOperationPublic } & Omit<
		GenericScriptDefinition<
			OperationManifest,
			Input,
			ResultWithChanges<Output>,
			Effect.Error<ReturnType<Run>>
		>,
		"run"
	> => ({
	...definition,
	definitionType: SANDBOX_SCRIPT_DEFINITION,
	output: OutputWithChanges(definition.output),
	manifest: { kind: "operation", slug: definition.slug, name: definition.name },
});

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
