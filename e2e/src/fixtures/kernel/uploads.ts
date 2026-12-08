import {
	ManagedAssetLocator,
	TemporaryUploadToken,
	UploadCompletion,
	type UploadIntentResponse,
} from "@ryot-io/contract/modules/assets/schemas";
import { webRequest } from "@ryot-io/testing/web-request";
import { Effect, Schema } from "effect";

import type { Client } from "./auth";

type UploadInput = {
	readonly fileName: string;
	readonly contentType: string;
	readonly body: string | Uint8Array;
	readonly kind: "permanent" | "temporary";
};

export const encodeUploadBody = (body: string | Uint8Array) =>
	typeof body === "string" ? new TextEncoder().encode(body) : body;

export const putUploadBytes = (
	client: Client,
	intent: UploadIntentResponse,
	body: Uint8Array,
	headers: Record<string, string> = intent.headers,
) =>
	webRequest(new URL(intent.uploadUrl, `${client.target.apiUrl}/`), {
		headers,
		method: intent.method,
		body: new Uint8Array(body),
	});

const uploadFile = (client: Client, input: UploadInput) =>
	Effect.gen(function* () {
		const body = encodeUploadBody(input.body);
		const intent = yield* client.call((c) =>
			c.uploads.createIntent({
				payload: {
					kind: input.kind,
					size: body.byteLength,
					fileName: input.fileName,
					contentType: input.contentType,
				},
			}),
		);
		const response = yield* putUploadBytes(client, intent, body);
		if (!response.ok) {
			throw new Error(`Could not upload ${input.fileName} (${response.status})`);
		}
		return yield* Schema.decodeUnknownEffect(UploadCompletion)(
			yield* Effect.promise(() => response.json()),
		);
	});

export const uploadPermanentAsset = (
	client: Client,
	options: Omit<UploadInput, "kind" | "body"> & { readonly body?: string | Uint8Array },
) =>
	uploadFile(client, {
		...options,
		kind: "permanent",
		body: options.body ?? `synthetic ${options.fileName}`,
	}).pipe(Effect.flatMap(Schema.decodeUnknownEffect(ManagedAssetLocator)));

export const uploadTemporaryFile = (client: Client, options: Omit<UploadInput, "kind">) =>
	uploadFile(client, { ...options, kind: "temporary" }).pipe(
		Effect.flatMap(Schema.decodeUnknownEffect(TemporaryUploadToken)),
		Effect.map(({ token }) => token),
	);
