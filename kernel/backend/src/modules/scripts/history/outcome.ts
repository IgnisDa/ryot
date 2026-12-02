import type { SandboxFailureKind, SandboxRunError } from "@ryot-app/contract/errors";
import type {
	AutomationFailureKind,
	ScriptRun,
} from "@ryot-app/contract/modules/automations/lifecycle";
import { ScriptRunLog } from "@ryot-app/contract/modules/automations/lifecycle";
import { JsonValue } from "@ryot-app/contract/schema/json";
import { utf8ByteLength } from "@ryot-app/plugin-backend-compiler/limits";
import { makeSandboxObservabilityCollector } from "@ryot-app/sandbox/host/observability";
import { sha256Base64Url } from "@ryot-app/ts-utils/crypto";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { Effect, Schema } from "effect";

/** The bytes one run's logs and error may take in history, and separately its output. */
export const SCRIPT_RUN_HISTORY_BYTES = 8_192;
export const SCRIPT_RUN_TRUNCATION_MARKER = "[script run output truncated]";
const OMITTED_ERROR = "[History error omitted: size limit]";

export type ScriptRunOutcome = Pick<
	ScriptRun,
	"logs" | "error" | "output" | "timing" | "failureKind"
>;

const SCRIPT_RUN_FAILURE_KINDS: Record<SandboxFailureKind, AutomationFailureKind> = {
	timeout: "sandbox-timeout",
	"invalid-input": "invalid-input",
	"invalid-output": "invalid-output",
	"script-failure": "business-failure",
	"missing-artifact": "missing-artifact",
	infrastructure: "sandbox-infrastructure",
	"resource-unavailable": "resource-unavailable",
	"external-uncertain": "external-uncertain-outcome",
};

export const scriptRunFailureKind = (kind: SandboxFailureKind) => SCRIPT_RUN_FAILURE_KINDS[kind];

/** A sandbox failure as a run records it: its failure kind, and the boundary reason's code if it has one. */
export const scriptRunFailure = (error: Pick<SandboxRunError, "data" | "kind" | "message">) => {
	const failureKind = scriptRunFailureKind(error.kind);
	return { failureKind, error: { message: error.message, code: error.data?.code ?? failureKind } };
};

/** A finished sandbox call as a run records it. */
export const sandboxScriptRunOutcome = (result: {
	readonly value: unknown;
	readonly logs: ReadonlyArray<string>;
	readonly timing?: undefined | ScriptRun["timing"];
	readonly error: null | Pick<SandboxRunError, "data" | "kind" | "message">;
}): ScriptRunOutcome => ({
	timing: result.timing ?? null,
	output: Schema.is(JsonValue)(result.value) ? result.value : null,
	logs: result.logs.map((message) => ({ message, level: "info" as const })),
	...(result.error === null ? { error: null, failureKind: null } : scriptRunFailure(result.error)),
});

const historyBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

const boundOutput = (output: null | JsonValue): null | JsonValue => {
	const serialized = stableStringify(output);
	if (utf8ByteLength(serialized) <= SCRIPT_RUN_HISTORY_BYTES) {
		return output;
	}
	const digest = sha256Base64Url(serialized);
	const wrap = (preview: string) => ({ digest, preview, marker: SCRIPT_RUN_TRUNCATION_MARKER });
	let low = 0;
	let high = serialized.length;
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (
			utf8ByteLength(stableStringify(wrap(serialized.slice(0, middle)))) <= SCRIPT_RUN_HISTORY_BYTES
		) {
			low = middle;
		} else {
			high = middle - 1;
		}
	}
	return wrap(serialized.slice(0, low));
};

const decodeLog = Schema.decodeEffect(
	Schema.fromJsonString(Schema.Struct({ ...ScriptRunLog.fields, kind: Schema.Literal("log") })),
);

/**
 * Sanitizes a run's logs and error through the sandbox's diagnostic collector and keeps them within
 * the history budget, dropping later logs first; the output is bounded separately.
 */
export const boundScriptRunOutcome = Effect.fnUntraced(function* (
	outcome: ScriptRunOutcome,
): Effect.fn.Return<ScriptRunOutcome> {
	const collector = makeSandboxObservabilityCollector();
	const sanitize = Effect.fnUntraced(function* (entry: ScriptRunLog) {
		if (
			historyBytes(entry) > SCRIPT_RUN_HISTORY_BYTES ||
			collector.record("log", [entry]) !== null
		) {
			return null;
		}
		const { kind: _kind, ...sanitized } = yield* decodeLog(
			collector.logs[collector.logs.length - 1] ?? "null",
		).pipe(Effect.orDie);
		return historyBytes(sanitized) > SCRIPT_RUN_HISTORY_BYTES ? null : sanitized;
	});
	let error =
		outcome.error === null
			? null
			: {
					code: outcome.error.code,
					message:
						(yield* sanitize({ level: "error", message: outcome.error.message }))?.message ??
						OMITTED_ERROR,
				};
	if (error !== null && historyBytes({ error, logs: [] }) > SCRIPT_RUN_HISTORY_BYTES) {
		error = { ...error, message: OMITTED_ERROR };
	}
	let used = historyBytes({ error, logs: [] });
	let count = 0;
	const logs =
		outcome.logs === null
			? null
			: (yield* Effect.forEach(outcome.logs, sanitize)).flatMap((value) => {
					if (value === null) {
						return [];
					}
					const size = historyBytes(value) + (count === 0 ? 0 : 1);
					if (used + size > SCRIPT_RUN_HISTORY_BYTES) {
						return [];
					}
					used += size;
					count += 1;
					return [value];
				});
	return {
		logs,
		error,
		timing: outcome.timing,
		failureKind: outcome.failureKind,
		output: boundOutput(outcome.output),
	};
});
