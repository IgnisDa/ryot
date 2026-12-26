import { describe, expect, it } from "bun:test";

import { Result, Schema } from "effect";

import {
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	PluginBridgeClientMessage,
	PluginBridgeHostMessage,
	PluginBridgeReady,
	PluginClientArtifactFromBase64,
	PluginCollectionRequest,
} from "./index";

const identity = {
	sessionId: "session-1",
	compositionHash: "hash-1",
	apiVersion: CLIENT_API_VERSION,
	format: CLIENT_ARTIFACT_FORMAT,
	compilerVersion: CLIENT_COMPILER_VERSION,
	bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
};

describe("plugin client artifact contract", () => {
	const fileMetadata = {
		name: "plugin.js",
		staticImports: ["react"],
		contentType: "text/javascript",
	};
	const packageFields = {
		imports: [],
		packageId: "test/client",
		clientDeclarationHash: "declaration-hash",
	};
	it("decodes canonical Base64 contents while retaining artifact validation", () => {
		const decode = Schema.decodeUnknownResult(PluginClientArtifactFromBase64);
		const artifact = { ...packageFields, hash: "hash" };
		const decoded = decode({ ...artifact, files: [{ ...fileMetadata, contents: "/wA=" }] });
		expect(Result.isSuccess(decoded)).toBe(true);
		if (Result.isSuccess(decoded)) {
			expect(decoded.success.files[0]?.contents).toEqual(new Uint8Array([0xff, 0x00]));
		}
		expect(
			Result.isFailure(
				decode({
					...artifact,
					files: [
						{ ...fileMetadata, contents: "/wA=" },
						{ ...fileMetadata, contents: "/wA=" },
					],
				}),
			),
		).toBe(true);
	});
});

describe("plugin client bridge contract", () => {
	it("admits only bounded, strict entity interest and update messages in their direction", () => {
		const client = Schema.decodeUnknownResult(PluginBridgeClientMessage);
		const host = Schema.decodeUnknownResult(PluginBridgeHostMessage);
		const interest = {
			foreground: ["root"],
			type: "entity-watches",
			visible: Array.from({ length: 499 }, (_, i) => `row-${i}`),
		};
		const update = { entityId: "root", reason: "translated", type: "entity-updated" };
		expect(Result.isSuccess(client(interest))).toBe(true);
		expect(Result.isSuccess(host(update))).toBe(true);
		expect(Result.isFailure(host(interest))).toBe(true);
		expect(Result.isFailure(client(update))).toBe(true);
		expect(Result.isFailure(client({ ...interest, foreground: ["root", "extra"] }))).toBe(true);
		for (const extra of [
			{ ticket: "secret" },
			{ requestId: "1" },
			{ userId: "user" },
			{ server: "url" },
		]) {
			expect(Result.isFailure(client({ ...interest, ...extra }))).toBe(true);
			expect(Result.isFailure(host({ ...update, ...extra }))).toBe(true);
		}
		expect(Result.isFailure(host({ ...update, reason: "changed" }))).toBe(true);
		expect(Result.isFailure(client({ ...interest, foreground: [123] }))).toBe(true);
		expect(
			Result.isFailure(
				Schema.decodeUnknownResult(PluginBridgeReady)({ ...identity, bridgeVersion: 6 }),
			),
		).toBe(true);
	});

	it("keeps the collection capability to create, membership, and reorder actions", () => {
		const decode = Schema.decodeUnknownResult(PluginCollectionRequest);
		const decodeClient = Schema.decodeUnknownResult(PluginBridgeClientMessage);
		const allowed = [
			{ action: "create", input: { name: "Favorites" } },
			{ action: "upsert-membership", input: { collectionId: "c-1", entityId: "entity-1" } },
			{ action: "remove-membership", input: { collectionId: "c-1", entityId: "entity-1" } },
			{
				action: "reorder-membership",
				input: {
					collectionId: "c-1",
					expectedRevision: 3,
					entityId: "entity-1",
					destination: { kind: "end" },
				},
			},
		];
		const rejected = [
			{ action: "update", input: { fields: [], name: "Renamed", collectionId: "c-1" } },
			{ action: "update", input: { name: "Renamed", description: null, collectionId: "c-1" } },
			{ action: "delete", input: { collectionId: "c-1" } },
			{ action: "delete-collection", input: { collectionId: "c-1" } },
		];

		for (const request of allowed) {
			expect(Result.isSuccess(decode(request))).toBe(true);
			expect(
				Result.isSuccess(
					decodeClient({ ...request, requestId: "collection-1", type: "collection-request" }),
				),
			).toBe(true);
		}
		for (const request of rejected) {
			expect(Result.isFailure(decode(request))).toBe(true);
			expect(
				Result.isFailure(
					decodeClient({ ...request, requestId: "collection-1", type: "collection-request" }),
				),
			).toBe(true);
		}
	});

	it("requires JSON operation inputs and rejects caller-supplied source hashes", () => {
		const decodeRequest = Schema.decodeUnknownResult(PluginBridgeClientMessage);
		const request = {
			requestId: "request-1",
			operationSlug: "greet",
			packageId: "test/fixture",
			type: "operation-request",
			input: { values: [null, true, 1, "ok"] },
		};

		expect(Result.isSuccess(decodeRequest(request))).toBe(true);
		expect(
			Result.isFailure(decodeRequest({ ...request, contentHash: "plugin-controlled-source-hash" })),
		).toBe(true);
		expect(Result.isFailure(decodeRequest({ ...request, input: { invalid: undefined } }))).toBe(
			true,
		);
	});
});
