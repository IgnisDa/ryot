import { Effect, Option } from "effect";
import { HttpServerError, type HttpServerRequest, type HttpServerResponse } from "effect/http";

type RequestDetails = {
	readonly userId: string;
	readonly traceId?: string;
	readonly "http.url": string;
};

const requestDetails = new WeakMap<object, RequestDetails>();

export function annotateHttpResponse(
	request: HttpServerRequest.HttpServerRequest,
	details: RequestDetails,
) {
	requestDetails.set(request.source, details);
}

const logResponse = (status: number, message: unknown) => {
	if (status >= 500) {
		return Effect.logError(message);
	}
	if (status === 429) {
		return Effect.logWarning(message);
	}
	return Effect.logDebug(message);
};

export const logHttpResponse = <E, R>(
	httpEffect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
	request: HttpServerRequest.HttpServerRequest,
	url: string,
) =>
	httpEffect.pipe(
		Effect.onExit((exit) => {
			const details = requestDetails.get(request.source);
			requestDetails.delete(request.source);
			const [response, cause] =
				exit._tag === "Failure"
					? HttpServerError.causeResponseStripped(exit.cause)
					: [exit.value, Option.none()];
			return Effect.annotateLogs(
				logResponse(
					response.status,
					Option.getOrElse(cause, () => "Sent HTTP response"),
				),
				{
					"http.url": url,
					"http.method": request.method,
					"http.status": response.status,
					...details,
				},
			);
		}),
		Effect.withLogSpan("http.span"),
	);
