import { expect, it } from "bun:test";

import type { SandboxFailureKind } from "@ryot-app/contract/errors";
import { SANDBOX_FAILURE_KINDS } from "@ryot-app/contract/modules/scripts/wire";

import { scriptRunFailure } from "./outcome";

const failureKind = (kind: SandboxFailureKind) =>
	scriptRunFailure({ kind, message: "failed" }).failureKind;

it("records an operation rejection as a business failure under its own code", () => {
	expect(
		scriptRunFailure({
			message: "Not allowed",
			kind: "script-failure",
			data: { code: "operation-rejected", reason: { namespace: "test", key: "test.declined" } },
		}),
	).toEqual({
		failureKind: "business-failure",
		error: { message: "Not allowed", code: "operation-rejected" },
	});
});

it("maps every sandbox failure kind onto its run failure kind", () => {
	expect(failureKind("timeout")).toBe("sandbox-timeout");
	expect(failureKind("infrastructure")).toBe("sandbox-infrastructure");
	expect(failureKind("resource-unavailable")).toBe("resource-unavailable");
	expect(failureKind("invalid-input")).toBe("invalid-input");
	expect(failureKind("invalid-output")).toBe("invalid-output");
	expect(failureKind("missing-artifact")).toBe("missing-artifact");
	expect(failureKind("external-uncertain")).toBe("external-uncertain-outcome");
	expect(failureKind("script-failure")).toBe("business-failure");
	expect(scriptRunFailure({ kind: "timeout", message: "slow" }).error).toEqual({
		message: "slow",
		code: "sandbox-timeout",
	});
	expect(SANDBOX_FAILURE_KINDS.map(failureKind)).toHaveLength(SANDBOX_FAILURE_KINDS.length);
});
