import { RyotQLBadRequest } from "@ryot-io/contract/modules/ryotql/contract";
import type { ExecutionSource } from "@ryot-io/contract/modules/ryotql/request";

export const invalidQuery = (message: string) =>
	new RyotQLBadRequest({ reason: { message, code: "invalid-query" } });

export const sourceUnavailable = (kind: ExecutionSource["kind"]) =>
	new RyotQLBadRequest({ reason: { kind, code: "source-unavailable" } });
