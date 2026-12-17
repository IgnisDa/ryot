import { CONTENT_RESTRICTION_HEADER } from "@ryot-io/contract/oauth";
import { Effect } from "effect";
import { HttpServerRequest } from "effect/http";

/** Whether the request comes from an app-store client, which must not receive restricted content. */
export const requestContentRestricted = Effect.map(
	HttpServerRequest.HttpServerRequest,
	(request) => request.headers[CONTENT_RESTRICTION_HEADER] === "restricted",
);
