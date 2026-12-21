import { describe, expect, it } from "bun:test";

import { BadRequest } from "@ryot-io/contract/errors";
import { SANDBOX_HOST_CAPABILITIES } from "@ryot-io/contract/modules/scripts/wire";
import { UserId } from "@ryot-io/contract/schema/brands";
import { Effect, PlatformError } from "effect";

import { selectSandboxHostFunctions } from "./executor";
import { sandboxPlatformFailureKind, toSandboxHostError } from "./invocation";
import { automationRunSubject, makeSubjectRunInput } from "./run-input.test-support";

describe("selectSandboxHostFunctions", () => {
	const selection: ReadonlyArray<
		readonly [
			name: string,
			kind: "workflow" | "operation",
			capabilities: undefined | ReadonlyArray<string>,
			bound: ReadonlyArray<string>,
			expected: ReadonlyArray<string>,
		]
	> = [
		["binds nothing without declared capabilities", "operation", undefined, ["log", "span"], []],
		[
			"never binds filesystem grant capabilities",
			"operation",
			["scratch", "artifact-read", "httpCall"],
			["scratch", "httpCall"],
			["httpCall"],
		],
		[
			"keeps replayJournal out of workflow selection",
			"workflow",
			["httpCall"],
			["httpCall", "replayJournal"],
			[],
		],
		[
			"binds only the ordinary capability beside replayJournal and an unknown name",
			"operation",
			["httpCall", "replayJournal", "unknown"],
			["httpCall", "replayJournal", "unknown"],
			["httpCall"],
		],
	];

	it.each(selection)("selects host functions: %s", (_name, kind, capabilities, bound, expected) => {
		const input = makeSubjectRunInput(
			{ type: "system" },
			{ kind, capabilities: capabilities === undefined ? undefined : [...capabilities] },
		);
		const functions = Object.fromEntries(bound.map((name) => [name, () => Effect.void]));

		expect(Object.keys(selectSandboxHostFunctions(functions, input))).toEqual([...expected]);
	});

	it("exposes only resource-free capabilities to non-workflow executions", () => {
		const input = makeSubjectRunInput(automationRunSubject(UserId.make("user_1")));
		const functions = Object.fromEntries(
			SANDBOX_HOST_CAPABILITIES.map((capability) => [capability, () => Effect.void]),
		);
		const selected = selectSandboxHostFunctions(functions, input);
		for (const capability of ["invokeCapability", "scratch", "artifact-read"] as const) {
			expect(selected).not.toHaveProperty(capability);
		}
		for (const capability of [
			"httpCall",
			"getCachedValue",
			"getPluginConfig",
			"listIntegrations",
			"getOAuthAccessToken",
			"getCurrentIntegration",
		] as const) {
			expect(selected).toHaveProperty(capability);
		}
	});
});

const systemError = (tag: "Busy" | "NotFound" | "WouldBlock", cause?: unknown) =>
	PlatformError.systemError({
		_tag: tag,
		method: "spawn",
		module: "ChildProcessSpawner",
		...(cause === undefined ? {} : { cause }),
	});

describe("sandboxPlatformFailureKind", () => {
	it("treats exhausted platform resources as retryable and other failures as infrastructure", () => {
		expect(sandboxPlatformFailureKind(systemError("Busy"))).toBe("resource-unavailable");
		expect(sandboxPlatformFailureKind(systemError("WouldBlock"))).toBe("resource-unavailable");
		expect(sandboxPlatformFailureKind(systemError("NotFound", { code: "EMFILE" }))).toBe(
			"resource-unavailable",
		);
		expect(sandboxPlatformFailureKind(systemError("NotFound", { code: "ENOENT" }))).toBe(
			"infrastructure",
		);
		expect(sandboxPlatformFailureKind(new Error("boom"))).toBe("infrastructure");
	});
});

it("reports a message reason by its key and keeps the message as data", () => {
	const reason = { namespace: "kernel", params: { limit: 3 }, key: "error.test.denied" };
	expect(toSandboxHostError(new BadRequest({ reason }))).toEqual({
		data: reason,
		message: "error.test.denied",
	});
});
