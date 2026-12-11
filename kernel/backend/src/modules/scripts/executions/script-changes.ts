import type { DbError, SandboxFailureKind } from "@ryot-io/contract/errors";
import type {
	AutomationPopulationContext,
	ExecutionLane,
} from "@ryot-io/contract/modules/automations/lifecycle";
import {
	type ChangeSet,
	type ChangeSetSummary,
	CommitConflictCode,
	type CommittedChanges,
} from "@ryot-io/contract/modules/changes/change-set";
import { Message } from "@ryot-io/i18n/message";
import { Context, type Effect, Schema } from "effect";

import type { CommitReceipt } from "#modules/mutations/idempotency";
import type { ScriptExecutionPrincipal } from "#modules/scripts/authorization/principal";

export type ScriptChangesInput = {
	readonly occurredAt: string;
	readonly lane: ExecutionLane;
	/** The durable identity of the script's execution, from which every committed ID derives. */
	readonly executionId: string;
	readonly changes: undefined | ChangeSet;
	readonly principal: ScriptExecutionPrincipal;
	readonly population?: AutomationPopulationContext;
};

type ScriptChangesFailure =
	| {
			readonly message: string;
			readonly code: "changes-rejected";
			readonly kind: Extract<SandboxFailureKind, "invalid-output">;
	  }
	| {
			readonly message: string;
			readonly code: CommitConflictCode | "policy-unavailable";
			readonly kind: Extract<SandboxFailureKind, "resource-unavailable">;
	  }
	| {
			readonly reason: Message;
			readonly message: string;
			readonly code: "policy-rejected" | "changes-refused";
			readonly kind: Extract<SandboxFailureKind, "script-failure">;
	  };

/**
 * A script's changes did not commit: a stale baseline, a policy that could not run, a policy
 * rejection, a refusal of what the changes ask for, or invalid changes.
 */
export class ScriptChangesRejected extends Schema.TaggedError<
	ScriptChangesRejected,
	{ readonly brand: unique symbol }
>()("ScriptChangesRejected", {
	reason: Schema.Union([
		Schema.Struct({ conflict: CommitConflictCode, code: Schema.Literal("conflict") }),
		Schema.Struct({ code: Schema.Literal("policy-unavailable") }),
		Schema.Struct({ message: Message, code: Schema.Literal("policy-rejected") }),
		Schema.Struct({ message: Message, code: Schema.Literal("refused") }),
		Schema.Struct({ message: Schema.String, code: Schema.Literal("invalid") }),
	]),
}) {}

/**
 * A conflict or an unavailable policy is retryable, a policy rejection or refusal is the script's
 * failure, anything else is invalid output.
 */
export const scriptChangesFailure = ({ reason }: ScriptChangesRejected): ScriptChangesFailure => {
	if (reason.code === "conflict") {
		return {
			code: reason.conflict,
			kind: "resource-unavailable",
			message: `Changes conflicted with a newer write (${reason.conflict})`,
		};
	}
	if (reason.code === "policy-unavailable") {
		return { code: reason.code, kind: "resource-unavailable", message: "A policy could not run" };
	}
	if (reason.code === "policy-rejected") {
		return {
			code: reason.code,
			kind: "script-failure",
			reason: reason.message,
			message: "A policy rejected the changes",
		};
	}
	if (reason.code === "refused") {
		return {
			kind: "script-failure",
			reason: reason.message,
			code: "changes-refused",
			message: "The changes were refused",
		};
	}
	return {
		kind: "invalid-output",
		code: "changes-rejected",
		message: `Changes were rejected (${reason.message})`,
	};
};

export class ScriptChanges extends Context.Service<
	ScriptChanges,
	{
		/**
		 * Validates the changes as `commit` would before writing, and writes nothing. A rejection of a
		 * part is the summary's; any other failure is `commit`'s.
		 */
		readonly validate: (
			input: ScriptChangesInput,
		) => Effect.Effect<ChangeSetSummary, DbError | ScriptChangesRejected>;
		/**
		 * Commits once per execution identity: the account's idempotency key holds the result. A system
		 * execution has no account, and may write only parts that repeat idempotently.
		 */
		readonly commitKeyed: (
			input: ScriptChangesInput,
		) => Effect.Effect<CommittedChanges, DbError | ScriptChangesRejected>;
		readonly commit: <A>(
			input: ScriptChangesInput & { readonly receipt: CommitReceipt<CommittedChanges, A> },
		) => Effect.Effect<A, DbError | ScriptChangesRejected>;
	}
>()("@ryot-io/kernel-backend/modules/scripts/executions/script-changes/ScriptChanges") {}
