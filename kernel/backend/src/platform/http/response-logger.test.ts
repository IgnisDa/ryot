import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Logger, type LogLevel, MutableRef, Ref, References } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { annotateHttpResponse, logHttpResponse } from "./response-logger";

type LogEntry = {
	readonly logLevel: LogLevel.LogLevel;
	readonly annotations: Readonly<Record<string, unknown>>;
};

class RecordedLogs extends Context.Service<
	RecordedLogs,
	{ readonly entries: Effect.Effect<ReadonlyArray<LogEntry>> }
>()("@ryot-io/kernel-backend/platform/http/response-logger.test/RecordedLogs") {}

const recordedLogsLayer = Layer.unwrap(
	Effect.gen(function* () {
		const entries = yield* Ref.make<ReadonlyArray<LogEntry>>([]);
		const logger = Logger.make<unknown, void>((options) =>
			MutableRef.update(entries.ref, (all) => [
				...all,
				{
					logLevel: options.logLevel,
					annotations: options.fiber.getRef(References.CurrentLogAnnotations),
				},
			]),
		);
		return Layer.mergeAll(
			Layer.succeed(RecordedLogs, { entries: Ref.get(entries) }),
			Layer.succeed(References.MinimumLogLevel, "Debug"),
			Logger.layer([logger]),
		);
	}),
);

layer(recordedLogsLayer)((test) => {
	test.effect(
		"logs a rejected authenticated request once with its final status and route template",
		() =>
			Effect.gen(function* () {
				const request = HttpServerRequest.fromWeb(
					new Request("http://server.test/api/widgets/private-token", { method: "POST" }),
				);
				const handler = Effect.gen(function* () {
					annotateHttpResponse(request.modify({ url: "/widgets/private-token" }), {
						userId: "user",
						traceId: "trace",
						"http.url": "/widgets/:token",
					});
					return yield* Effect.fail("rejected");
				});
				const api = handler.pipe(
					Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 400 })),
				);
				const response = yield* logHttpResponse(api, request, request.url);
				expect(response.status).toBe(400);
				expect(yield* (yield* RecordedLogs).entries).toEqual([
					{
						logLevel: "Debug",
						annotations: {
							userId: "user",
							traceId: "trace",
							"http.status": 400,
							"http.method": "POST",
							"http.url": "/widgets/:token",
						},
					},
				]);
			}),
		testTimeout,
	);
});

layer(recordedLogsLayer)((test) => {
	test.effect(
		"distinguishes ordinary responses, rate limits and server errors",
		() =>
			Effect.gen(function* () {
				for (const status of [204, 429, 500]) {
					const request = HttpServerRequest.fromWeb(new Request("http://server.test/widgets"));
					yield* logHttpResponse(
						Effect.succeed(HttpServerResponse.empty({ status })),
						request,
						"/widgets",
					);
				}
				const entries = yield* (yield* RecordedLogs).entries;
				expect(
					entries.map(({ logLevel, annotations }) => [logLevel, annotations["http.status"]]),
				).toEqual([
					["Debug", 204],
					["Warn", 429],
					["Error", 500],
				]);
			}),
		testTimeout,
	);
});
