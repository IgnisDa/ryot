import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import type {
	ExecutionRequest,
	FrameExecutionRequest,
} from "@ryot-io/contract/modules/ryotql/request";
import { Effect } from "effect";

const MAX_REMEMBERED_CHARACTERS = 32 * 1024 * 1024;

type InlineDocument = Extract<ExecutionRequest["source"], { kind: "inline" }>["document"];

/**
 * Documents a client sent before, so it can name them by fingerprint instead of uploading them again.
 * Each account has its own, because the client picks the fingerprint. The least recently used go
 * first, and a client whose document is gone sends it once more. One larger than the capacity is not
 * kept, since it would push out every other one.
 */
export const makeRememberedDocuments = (capacity = MAX_REMEMBERED_CHARACTERS) => {
	let held = 0;
	const documents = new Map<string, { readonly size: number; readonly document: InlineDocument }>();
	const forget = (key: string) => {
		held -= documents.get(key)?.size ?? 0;
		documents.delete(key);
	};
	const remember = (key: string, document: InlineDocument) => {
		forget(key);
		const size = JSON.stringify(document).length;
		if (size > capacity) {
			return;
		}
		documents.set(key, { size, document });
		held += size;
		for (const oldest of documents.keys()) {
			if (held <= capacity) {
				return;
			}
			forget(oldest);
		}
	};
	const recall = (key: string) => {
		const entry = documents.get(key);
		if (entry !== undefined) {
			documents.delete(key);
			documents.set(key, entry);
		}
		return entry?.document;
	};
	return {
		resolve: (
			userId: string,
			{ source, remember: fingerprint, ...values }: FrameExecutionRequest,
		): Effect.Effect<ExecutionRequest, RyotQLBadRequest> =>
			Effect.suspend(() => {
				if (source.kind !== "remembered") {
					if (source.kind === "inline" && fingerprint !== undefined) {
						remember(`${userId}:${fingerprint}`, source.document);
					}
					return Effect.succeed({ ...values, source });
				}
				const document = recall(`${userId}:${source.fingerprint}`);
				return document === undefined
					? Effect.fail(new RyotQLBadRequest({ reason: { code: "document-not-remembered" } }))
					: Effect.succeed({
							...values,
							source: {
								document,
								kind: "inline" as const,
								...(source.query === undefined ? {} : { query: source.query }),
							},
						});
			}),
	};
};
