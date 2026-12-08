import { TemporaryUploadToken } from "@ryot-io/contract/modules/assets/schemas";
import { UPLOAD_MAX_FILE_BYTES } from "@ryot-io/contract/modules/assets/upload-policy";
import { imagesField } from "@ryot-io/contract/schema/core";
import { randomUuid } from "@ryot-io/testing/random";
import { webRequest } from "@ryot-io/testing/web-request";
import { Effect, Schema } from "effect";

import {
	createAuthenticatedClient,
	createEntity,
	createEntitySchema,
	encodeUploadBody,
	putUploadBytes,
	uploadPermanentAsset,
} from "~/fixtures/kernel";
import { assertTaggedError } from "~/support/assertions";
import { afterAll, beforeAll, describe, expect, it, runPromise } from "~/support/effect-test";
import { getSharedHarnessTarget } from "~/support/harness-target";
import { startIsolatedHarness } from "~/support/isolated-harness";

let fallbackHarness: undefined | Effect.Success<ReturnType<typeof startIsolatedHarness>>;
let fallbackTarget: Effect.Success<ReturnType<typeof startIsolatedHarness>>["target"];

const expectValidExpiry = (expiresAt: string | undefined) => {
	expect(expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
	expect(Number.isNaN(Date.parse(expiresAt ?? ""))).toBe(false);
};

beforeAll(() =>
	runPromise(
		Effect.gen(function* () {
			fallbackHarness = yield* startIsolatedHarness("Upload fallback api", {
				FILE_STORAGE_S3_URL: "",
				FILE_STORAGE_S3_REGION: "",
				FILE_STORAGE_S3_BUCKET_NAME: "",
				FILE_STORAGE_USER_QUOTA_MIB: "1",
				FILE_STORAGE_S3_ACCESS_KEY_ID: "",
				FILE_STORAGE_S3_SECRET_ACCESS_KEY: "",
			});
			fallbackTarget = fallbackHarness.target;
		}),
	),
);

afterAll(() => runPromise(fallbackHarness?.stop ?? Effect.void));

const uploadAsset = (
	fileName: string,
	contentType: string,
	target = getSharedHarnessTarget(),
	body = "title\nexample",
) =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient(target);
		const asset = yield* uploadPermanentAsset(client, { body, fileName, contentType });
		return { asset, client };
	});

const createTemporaryIntent = (fileName: string, contentType: string, body: string) =>
	Effect.gen(function* () {
		const { client } = yield* createAuthenticatedClient();
		const bytes = encodeUploadBody(body);
		const intent = yield* client.call((c) =>
			c.uploads.createIntent({
				payload: { fileName, contentType, kind: "temporary", size: bytes.byteLength },
			}),
		);
		return { bytes, client, intent };
	});

describe("managed asset references", () => {
	it.live("rejects another user's locator", () =>
		Effect.gen(function* () {
			const { asset } = yield* uploadAsset("owned.png", "image/png");
			const stranger = yield* createAuthenticatedClient();
			const schema = yield* createEntitySchema(stranger.client, {
				pluginSlug: `foreign-asset-${yield* randomUuid}`,
				propertiesSchema: { fields: { images: imagesField("Attached images") } },
			});
			const rejected = yield* Effect.flip(
				createEntity(stranger.client, {
					name: "Borrowed attachment",
					entitySchema: schema.reference,
					properties: { images: [asset] },
				}),
			);
			assertTaggedError(rejected, "EntityBadRequest");
			expect(rejected.reason).toEqual({ code: "asset-forbidden" });
		}),
	);
});

describe("POST /uploads/intents", () => {
	it.live("selects S3 for permanent uploads when S3 is configured", () =>
		Effect.gen(function* () {
			const { asset, client } = yield* uploadAsset("report.csv", "text/csv");
			expect(asset).toMatchObject({ type: "s3" });
			expect(asset.key).toMatch(/^permanent\/.+\.csv$/);
			const resolved = yield* client.call((c) =>
				c.uploads.resolveDownloads({ payload: { assets: [asset] } }),
			);
			expect(resolved[0]?.asset).toEqual(asset);
			expect(resolved[0]?.downloadUrl).toMatch(/^https?:\/\//);
			expectValidExpiry(resolved[0]?.expiresAt);
		}),
	);

	it.live("falls back to local storage for permanent uploads when S3 is not configured", () =>
		Effect.gen(function* () {
			const apiUrl = fallbackTarget.apiUrl;
			const { asset, client } = yield* uploadAsset("report.csv", "text/csv", fallbackTarget);
			expect(asset).toMatchObject({ type: "local" });
			expect(asset.key).toMatch(/^permanent\/.+\.csv$/);
			const resolved = yield* client.call((c) =>
				c.uploads.resolveDownloads({ payload: { assets: [asset] } }),
			);
			const downloadUrl = resolved[0]?.downloadUrl;
			expect(downloadUrl?.startsWith("uploads/local/download?")).toBe(true);
			expectValidExpiry(resolved[0]?.expiresAt);
			const downloadResponse = yield* webRequest(new URL(downloadUrl ?? "", `${apiUrl}/`));
			expect(downloadResponse.status).toBe(200);
			expect(yield* Effect.promise(() => downloadResponse.text())).toBe("title\nexample");
		}),
	);

	it.live("serves local SVG artwork as a sandboxed attachment", () =>
		Effect.gen(function* () {
			const apiUrl = fallbackTarget.apiUrl;
			const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" />';
			const { asset, client } = yield* uploadAsset(
				"cover.svg",
				"image/svg+xml",
				fallbackTarget,
				svg,
			);
			const [resolved] = yield* client.call((c) =>
				c.uploads.resolveDownloads({ payload: { assets: [asset] } }),
			);
			const response = yield* webRequest(new URL(resolved?.downloadUrl ?? "", `${apiUrl}/`));
			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe("image/svg+xml");
			expect(response.headers.get("content-disposition")).toBe("attachment");
			expect(response.headers.get("content-security-policy")).toBe("sandbox");
			expect(response.headers.get("x-content-type-options")).toBe("nosniff");
			expect(yield* Effect.promise(() => response.text())).toBe(svg);
		}),
	);

	it.live("completes a temporary upload with a token when its bytes arrive", () =>
		Effect.gen(function* () {
			const { bytes, client, intent } = yield* createTemporaryIntent(
				"report.csv",
				"text/csv",
				"temporary data",
			);
			expect(intent.uploadUrl).toMatch(new RegExp(`^uploads/intents/${intent.intentId}\\?ticket=`));
			const response = yield* putUploadBytes(client, intent, bytes);
			expect(response.status).toBe(200);
			const token = yield* Schema.decodeUnknownEffect(TemporaryUploadToken)(
				yield* Effect.promise(() => response.json()),
			);
			expect(token.token).toMatch(/^[A-Za-z0-9_-]+$/);
			expect(token.expiresAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
			const replay = yield* putUploadBytes(client, intent, bytes);
			expect(replay.status).toBe(400);
		}),
	);

	it.live("rejects declared sizes past the file limit and bodies that differ from them", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const oversized = yield* Effect.flip(
				client.call((c) =>
					c.uploads.createIntent({
						payload: {
							kind: "temporary",
							contentType: "text/csv",
							fileName: "oversized.csv",
							size: UPLOAD_MAX_FILE_BYTES + 1,
						},
					}),
				),
			);
			assertTaggedError(oversized, "UploadBadRequest");
			expect(oversized.reason).toEqual({
				code: "upload-too-large",
				maxBytes: UPLOAD_MAX_FILE_BYTES,
				actualBytes: UPLOAD_MAX_FILE_BYTES + 1,
			});

			const { intent } = yield* createTemporaryIntent("short.csv", "text/csv", "abc");
			const longer = yield* putUploadBytes(client, intent, encodeUploadBody("abcd"));
			expect(longer.status).toBe(400);
		}),
	);

	it.live("rejects permanent intents past the per-user quota", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient(fallbackTarget);
			const rejected = yield* Effect.flip(
				client.call((c) =>
					c.uploads.createIntent({
						payload: {
							kind: "permanent",
							fileName: "quota.csv",
							size: 1024 * 1024 + 1,
							contentType: "text/csv",
						},
					}),
				),
			);
			assertTaggedError(rejected, "UploadBadRequest");
			expect(rejected.reason).toEqual({
				usedBytes: 0,
				kind: "permanent",
				limitBytes: 1024 * 1024,
				code: "storage-quota-exceeded",
				requestedBytes: 1024 * 1024 + 1,
			});
		}),
	);

	it.live("falls back from empty and octet-stream declarations by safe extension", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			for (const contentType of ["", "application/octet-stream"]) {
				const intent = yield* client.call((c) =>
					c.uploads.createIntent({
						payload: { size: 1, contentType, kind: "temporary", fileName: "fallback.csv" },
					}),
				);
				expect(intent.headers).toEqual({ "content-type": "text/csv" });
			}
			for (const fileName of ["fallback.pdf", "fallback.unknown"]) {
				const error = yield* Effect.flip(
					client.call((c) =>
						c.uploads.createIntent({
							payload: {
								size: 1,
								fileName,
								kind: "temporary",
								contentType: "application/octet-stream",
							},
						}),
					),
				);
				assertTaggedError(error, "UploadBadRequest");
				expect(error.reason.code).toBe("unsupported-file-extension");
			}
		}),
	);

	it.live("rejects unsupported content types", () =>
		Effect.gen(function* () {
			const { client } = yield* createAuthenticatedClient();
			const unsupported = yield* Effect.flip(
				client.call((c) =>
					c.uploads.createIntent({
						payload: {
							size: 1,
							kind: "permanent",
							fileName: "document.pdf",
							contentType: "application/pdf",
						},
					}),
				),
			);
			assertTaggedError(unsupported, "UploadBadRequest");
			expect(unsupported.reason).toEqual({
				code: "unsupported-file-type",
				contentType: "application/pdf",
			});
		}),
	);

	it.live("binds upload URLs to their ticket and content type", () =>
		Effect.gen(function* () {
			const { bytes, client, intent } = yield* createTemporaryIntent(
				"signed.csv",
				"text/csv",
				"signed",
			);
			const tampered = new URL(intent.uploadUrl, `${getSharedHarnessTarget().apiUrl}/`);
			tampered.searchParams.set("ticket", "invalid");
			const invalidTicket = yield* webRequest(tampered, {
				method: intent.method,
				headers: intent.headers,
				body: new Uint8Array(bytes),
			});
			expect(invalidTicket.status).toBe(400);

			const mismatchedContentType = yield* putUploadBytes(client, intent, bytes, {
				...intent.headers,
				"content-type": "application/json",
			});
			expect(mismatchedContentType.status).toBe(400);
		}),
	);

	it.live("requires authentication for upload intents", () =>
		Effect.gen(function* () {
			const response = yield* webRequest(`${getSharedHarnessTarget().apiUrl}/uploads/intents`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: '{"kind":"temporary","fileName":"report.csv","contentType":"text/csv","size":1}',
			});
			expect(response.status).toBe(401);
		}),
	);
});

describe("GET /uploads/local/download", () => {
	it.live("serves local files with HEAD and byte range support", () =>
		Effect.gen(function* () {
			const apiUrl = fallbackTarget.apiUrl;
			const { asset, client } = yield* uploadAsset("report.csv", "text/csv", fallbackTarget);
			const resolved = yield* client.call((c) =>
				c.uploads.resolveDownloads({ payload: { assets: [asset] } }),
			);
			expectValidExpiry(resolved[0]?.expiresAt);
			const downloadUrl = new URL(resolved[0]?.downloadUrl ?? "", `${apiUrl}/`);
			const head = yield* webRequest(downloadUrl, { method: "HEAD" });
			expect(head.status).toBe(200);
			expect(head.headers.get("content-type")).toContain("text/csv");
			expect(head.headers.get("content-length")).toBe("13");
			expect(head.headers.get("content-disposition")).toBe("inline");
			const range = yield* webRequest(downloadUrl, { headers: { Range: "bytes=0-4" } });
			expect(range.status).toBe(206);
			expect(range.headers.get("content-range")).toBe("bytes 0-4/13");
			expect(yield* Effect.promise(() => range.text())).toBe("title");
			const invalidRange = yield* webRequest(downloadUrl, { headers: { Range: "bytes=99-100" } });
			expect(invalidRange.status).toBe(416);
			expect(invalidRange.headers.get("content-range")).toBe("bytes */13");

			const invalidSignature = new URL(downloadUrl);
			invalidSignature.searchParams.set("signature", "invalid");
			const invalidSignatureResponse = yield* webRequest(invalidSignature);
			expect(invalidSignatureResponse.status).toBe(400);
		}),
	);
});
