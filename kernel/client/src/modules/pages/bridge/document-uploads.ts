import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import type { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import type {
	ExecutionRequest,
	ExecutionSource,
	FrameExecutionRequest,
} from "@ryot-io/contract/modules/ryotql/request";
import { Effect } from "effect";

import type { AuthenticatedApiError } from "#/api/authenticated";
import type { ApiScope } from "#/api/scope";
import type { ClientStorage } from "#/persistence/storage";

/** Below this a fingerprint saves less than it costs to keep. */
const SMALLEST_FINGERPRINTED = 1_024;

const isForgotten = (error: AuthenticatedApiError) =>
	error.cause instanceof RyotQLBadRequest && error.cause.reason.code === "document-not-remembered";

/** Uploads an inline document once, then names it by fingerprint while the server still holds it. */
export const executeSendingDocumentOnce = (input: {
	readonly scope: ApiScope;
	readonly request: ExecutionRequest;
	readonly storage: Pick<ClientStorage["Service"], "documentSent" | "setDocumentSent">;
	readonly execute: (
		request: FrameExecutionRequest,
	) => Effect.Effect<RyotQLResponse, AuthenticatedApiError>;
}) => {
	const { scope, storage, execute, request } = input;
	const source: ExecutionSource = request.source;
	const text = source.kind === "inline" ? JSON.stringify(source.document) : "";
	if (source.kind !== "inline" || text.length < SMALLEST_FINGERPRINTED) {
		return execute(request);
	}
	const fingerprint = bytesToHex(sha256(utf8ToBytes(text))).slice(0, 32);
	const upload = execute({ ...request, remember: fingerprint }).pipe(
		Effect.tap(() => storage.setDocumentSent(scope, fingerprint, true)),
	);
	return Effect.flatMap(storage.documentSent(scope, fingerprint), (sent) =>
		sent
			? execute({
					...request,
					source: {
						fingerprint,
						kind: "remembered",
						...(source.query === undefined ? {} : { query: source.query }),
					},
				}).pipe(
					Effect.catchIf(isForgotten, () =>
						storage.setDocumentSent(scope, fingerprint, false).pipe(Effect.andThen(upload)),
					),
				)
			: upload,
	);
};
