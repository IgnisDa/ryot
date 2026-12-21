import { describe, expect, it } from "bun:test";

import { Result, Schema } from "effect";

import { BACKGROUND_SUBMISSION_KEY_MAX_LENGTH } from "./background-submissions";
import { PluginBridgeClientMessage, PluginBridgeHostMessage } from "./messages";

const decodeClient = Schema.decodeUnknownResult(PluginBridgeClientMessage);
const decodeHost = Schema.decodeUnknownResult(PluginBridgeHostMessage);

const request = {
	requestId: "request-1",
	idempotencyKey: "key-1",
	packageId: "test/fixture",
	operationSlug: "log-activity",
	input: { entityId: "entity-1" },
	type: "background-operation-request",
	submittedAt: "2026-10-19T00:00:00.000Z",
	label: { params: { entry: 3 }, key: "activity.logged" },
};

describe("background submission bridge contract", () => {
	it("admits a labelled request with a bounded idempotency key from the plugin only", () => {
		expect(Result.isSuccess(decodeClient(request))).toBe(true);
		expect(Result.isFailure(decodeHost(request))).toBe(true);
		const { idempotencyKey: _key, ...withoutKey } = request;
		expect(Result.isFailure(decodeClient(withoutKey))).toBe(true);
		expect(Result.isFailure(decodeClient({ ...request, idempotencyKey: "" }))).toBe(true);
		expect(
			Result.isSuccess(
				decodeClient({
					...request,
					idempotencyKey: "k".repeat(BACKGROUND_SUBMISSION_KEY_MAX_LENGTH),
				}),
			),
		).toBe(true);
		expect(
			Result.isFailure(
				decodeClient({
					...request,
					idempotencyKey: "k".repeat(BACKGROUND_SUBMISSION_KEY_MAX_LENGTH + 1),
				}),
			),
		).toBe(true);
		expect(
			Result.isFailure(decodeClient({ ...request, contentHash: "plugin-controlled-hash" })),
		).toBe(true);
		expect(Result.isFailure(decodeClient({ ...request, action: { url: "https://x" } }))).toBe(true);
	});
});
