import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Layer, ManagedRuntime } from "effect";
import {
	HttpClient,
	HttpClientError,
	type HttpClientRequest,
	HttpClientResponse,
} from "effect/http";

import { AuthenticatedApi, AuthenticatedApiError } from "#/api/authenticated";
import { ServerOrigin } from "#/api/origin";
import type { ApiScope } from "#/api/scope";
import { type UploadByteTransfer, UploadsApi } from "#/api/uploads";

const scope: ApiScope = { userId: "user-1", serverUrl: ServerOrigin.make("https://ryot.example") };

const transfer: UploadByteTransfer = {
	contentType: "text/csv",
	headers: { "content-type": "text/csv" },
	uploadUrl: "uploads/intents/intent-1?ticket=signed",
	source: new Blob(["id,title"], { type: "text/csv" }),
};

type StubResponse = Effect.Effect<
	HttpClientResponse.HttpClientResponse,
	HttpClientError.HttpClientError
>;

const stubAuth = Layer.succeed(AuthenticatedApi, {
	run: () => Effect.die("not used"),
	authorization: () => Effect.die("not used"),
});

const stubHttp = (respond: (request: HttpClientRequest.HttpClientRequest) => StubResponse) => {
	const seen: Array<{
		readonly url: string;
		readonly request: HttpClientRequest.HttpClientRequest;
	}> = [];
	return {
		seen,
		layer: Layer.succeed(
			HttpClient.HttpClient,
			HttpClient.make((request, url) => {
				seen.push({ request, url: url.toString() });
				return respond(request);
			}),
		),
	};
};

const token = { token: "upload-token", expiresAt: "2026-09-04T12:15:00.000Z" };

const accepted = (request: HttpClientRequest.HttpClientRequest) =>
	Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(token)));

const runPutBytes = (input: UploadByteTransfer) =>
	Effect.flatMap(UploadsApi, (api) => api.putBytes(scope, input));

describe("uploads API", () => {
	it.live(
		"resolves a relative upload URL, sends the blob bytes with its headers, and decodes the completion",
		() => {
			const http = stubHttp(accepted);
			const runtime = ManagedRuntime.make(
				UploadsApi.layer.pipe(Layer.provide(Layer.mergeAll(stubAuth, http.layer))),
			);
			return Effect.gen(function* () {
				expect(yield* Effect.promise(() => runtime.runPromise(runPutBytes(transfer)))).toEqual(
					token,
				);

				expect(http.seen).toHaveLength(1);
				const sent = http.seen[0];
				expect(sent.url).toBe("https://ryot.example/api/uploads/intents/intent-1?ticket=signed");
				expect(sent.request.method).toBe("PUT");
				expect(sent.request.headers).toMatchObject({ "content-type": "text/csv" });
				const body = sent.request.body;
				expect(body._tag).toBe("Uint8Array");
				if (body._tag === "Uint8Array") {
					expect(body.contentType).toBe("text/csv");
					expect(Array.from(body.body)).toEqual(Array.from(new TextEncoder().encode("id,title")));
				}
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"maps a rejected transfer status to its numeric cause",
		() => {
			const http = stubHttp((request) =>
				Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 403 }))),
			);
			const runtime = ManagedRuntime.make(
				UploadsApi.layer.pipe(Layer.provide(Layer.mergeAll(stubAuth, http.layer))),
			);
			return Effect.gen(function* () {
				const error = yield* Effect.promise(() =>
					runtime.runPromise(Effect.flip(runPutBytes(transfer))),
				);

				expect(error).toBeInstanceOf(AuthenticatedApiError);
				expect(error.cause).toBe(403);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);

	it.live(
		"wraps a transport failure without a status",
		() => {
			const http = stubHttp((request) =>
				Effect.fail(
					new HttpClientError.HttpClientError({
						reason: new HttpClientError.TransportError({ request, description: "offline" }),
					}),
				),
			);
			const runtime = ManagedRuntime.make(
				UploadsApi.layer.pipe(Layer.provide(Layer.mergeAll(stubAuth, http.layer))),
			);
			return Effect.gen(function* () {
				const error = yield* Effect.promise(() =>
					runtime.runPromise(Effect.flip(runPutBytes(transfer))),
				);

				expect(error).toBeInstanceOf(AuthenticatedApiError);
				expect(error.cause).toBeInstanceOf(HttpClientError.HttpClientError);
			}).pipe(Effect.ensuring(Effect.promise(() => runtime.dispose())));
		},
		testTimeout,
	);
});
