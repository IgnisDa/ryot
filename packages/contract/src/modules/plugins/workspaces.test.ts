import { describe, expect, test } from "bun:test";

import { Exit, Schema } from "effect";

import { PLUGIN_CAPTURE_MAX_BYTES, SavePluginCaptureBody } from "./workspaces";

const body = (bytes: number) => ({
	draftRevision: 1,
	revisionId: "revision",
	image: Buffer.alloc(bytes).toString("base64"),
});

describe("SavePluginCaptureBody", () => {
	test("accepts an image up to the capture byte limit and refuses a larger one", () => {
		const decode = Schema.decodeUnknownExit(SavePluginCaptureBody);
		expect(Exit.isSuccess(decode(body(PLUGIN_CAPTURE_MAX_BYTES)))).toBe(true);
		expect(Exit.isFailure(decode(body(PLUGIN_CAPTURE_MAX_BYTES + 1)))).toBe(true);
	});
});
