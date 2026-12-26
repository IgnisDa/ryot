import {
	messageReasonOf,
	type SandboxFailureKind,
	unknownToMessage,
} from "@ryot-io/contract/errors";
import type { ExecutionLane } from "@ryot-io/contract/modules/automations/lifecycle";
import type { SandboxBoundaryReason } from "@ryot-io/contract/modules/scripts/boundary-reason";
import type { SandboxExecutionGrants } from "@ryot-io/contract/modules/scripts/schemas";
import type { SandboxHostCapability } from "@ryot-io/contract/modules/scripts/wire";
import { isJsonValue, type JsonValue } from "@ryot-io/contract/schema/json";
import type { SandboxHostImplementationMap as SdkSandboxHostImplementationMap } from "@ryot-io/plugin-backend-sdk/core";
import type { SandboxHostError } from "@ryot-io/plugin-backend-sdk/wire";
import type {
	WorkflowDurableResult,
	WorkflowHostRequest,
} from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import { isObjectRecord } from "@ryot-io/ts-utils/predicates";
import { Effect, PlatformError, type Schema } from "effect";

import type { SandboxAdmissionLease } from "./admission";
import type { SandboxInlineProgress } from "./inline-progress";
import type { SandboxPinnedJournal } from "./pinned-journal";
import type { SandboxPrincipal } from "./principal";
import type { SandboxShortWait } from "./short-wait";

export type SandboxHostImplementationMap = SdkSandboxHostImplementationMap<SandboxRunInput>;

export type BoundHostFunction = (
	args: ReadonlyArray<unknown>,
) => Effect.Effect<unknown, SandboxHostError | Schema.SchemaError>;

export type SandboxInlineDurableHost = {
	readonly capabilities: ReadonlyArray<SandboxHostCapability>;
	readonly settle: (
		requests: ReadonlyArray<WorkflowHostRequest>,
		wait: SandboxShortWait,
		checkpoint: (progress: SandboxInlineProgress) => Effect.Effect<void>,
	) => Effect.Effect<null | ReadonlyArray<null | WorkflowDurableResult>>;
};

export type SandboxRunInput = {
	readonly context: unknown;
	readonly startedAt: string;
	readonly lane: ExecutionLane;
	readonly executionId: string;
	/**
	 * `declaration` evaluates the module with no host API and returns what its default export
	 * declares, for a `plugin-build` subject only; absent runs the module's definition.
	 */
	readonly mode?: "declaration";
	/** The property of the completed result whose value names the scratch files to harvest; the result itself when absent. */
	readonly harvestRoot?: string;
	readonly compiledCode: string;
	/** The context's byte limit; `SANDBOX_LIMITS.execution.contextBytes` when absent. */
	readonly contextBytes?: number;
	readonly checkpoint?: JsonValue;
	readonly compiledFormat: number;
	readonly principal: SandboxPrincipal;
	readonly workflowExecutionId?: string;
	readonly lease?: SandboxAdmissionLease;
	readonly grants?: SandboxExecutionGrants;
	readonly replayJournal?: SandboxPinnedJournal;
	readonly inlineDurableHost?: SandboxInlineDurableHost;
};

export const toSandboxHostError = (error: unknown): SandboxHostError => {
	if (
		isObjectRecord(error) &&
		isObjectRecord(error["reason"]) &&
		typeof error["reason"]["code"] === "string" &&
		isJsonValue(error["reason"])
	) {
		const message = [error["message"], error["reason"]["message"]].find(
			(candidate) => typeof candidate === "string" && candidate.length > 0,
		);
		return {
			data: error["reason"],
			message: typeof message === "string" ? message : error["reason"]["code"],
		};
	}
	const reason = messageReasonOf(error);
	if (reason !== undefined) {
		return { message: reason.key, data: toSandboxJsonValue(reason) };
	}
	if (isObjectRecord(error) && typeof error["message"] === "string") {
		return { ...error, message: error["message"] || errorIdentity(error) };
	}
	return { message: unknownToMessage(error) };
};

// Tagged errors without a message field still name what failed.
const errorIdentity = (error: Record<string, unknown>) =>
	[error["_tag"], error["code"]].filter((part) => typeof part === "string").join(": ");

export const sandboxHostFailure = (
	message: string,
	data?: SandboxBoundaryReason,
): Effect.Effect<never, SandboxHostError> =>
	Effect.fail(
		data === undefined ? toSandboxHostError(message) : { message, data: toSandboxJsonValue(data) },
	);

const EXHAUSTED_RESOURCE_CODES = new Set(["EAGAIN", "EMFILE", "ENFILE", "ENOMEM"]);

export const sandboxPlatformFailureKind = (error: unknown): SandboxFailureKind => {
	if (
		!(error instanceof PlatformError.PlatformError) ||
		!(error.reason instanceof PlatformError.SystemError)
	) {
		return "infrastructure";
	}
	if (error.reason._tag === "Busy" || error.reason._tag === "WouldBlock") {
		return "resource-unavailable";
	}
	const cause = error.reason.cause;
	const code = isObjectRecord(cause) ? cause["code"] : undefined;
	return typeof code === "string" && EXHAUSTED_RESOURCE_CODES.has(code)
		? "resource-unavailable"
		: "infrastructure";
};

export const sandboxHostEffect = <A, E>(effect: Effect.Effect<A, E>) =>
	effect.pipe(Effect.mapError(toSandboxHostError));

export const toSandboxJsonValue = (value: unknown): JsonValue =>
	isJsonValue(value) ? value : null;
