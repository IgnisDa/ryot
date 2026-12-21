import { describe, expect, it } from "bun:test";

import { BadRequest, validationFailed } from "@ryot-io/contract/errors";
import type { Message } from "@ryot-io/i18n/message";
import { Text } from "@ryot-io/i18n/text";

import { OperationRejected, RyotClientError } from "../client/errors";
import { formatError, validationIssuesOf } from "./errors";

const t = (message: Message) => Text(`${message.namespace}:${message.key}`);
const rejection = { namespace: "fixture", key: "operation.rejected" };

describe("formatError", () => {
	it("renders an operation rejection, a read-only frame and the message reason of a wrapped contract error", () => {
		expect<string>(formatError(t, new OperationRejected({ rejection }))).toBe(
			"fixture:operation.rejected",
		);
		expect<string>(
			formatError(t, { cause: new BadRequest({ reason: { key: "a.b", namespace: "kernel" } }) }),
		).toBe("kernel:a.b");
		expect<string>(formatError(t, new RyotClientError({ reason: "read-only-frame" }))).toBe(
			"kernel:error.pages.read-only-frame",
		);
	});
});

it("retains server validation paths through transport error causes", () => {
	const issues = [{ issue: "missing-key" as const, path: ["field.with.dots", 1, "name"] }];
	expect(validationIssuesOf({ cause: { cause: validationFailed(issues) } })).toEqual(issues);
	expect(validationIssuesOf(new Error("Network"))).toEqual([]);
});
