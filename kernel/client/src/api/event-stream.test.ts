import { describe, expect } from "bun:test";

import { EVENT_STREAM_HEARTBEAT_INTERVAL } from "@ryot-app/contract/event-stream";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Duration, Effect, Exit, Fiber, Option, Queue } from "effect";
import { TestClock } from "effect/testing";

import { EventStreamClosed, openEventStream } from "#/api/event-stream";

const encoder = new TextEncoder();

const openTestStream = Effect.fnUntraced(function* () {
	let controller: undefined | ReadableStreamDefaultController<Uint8Array>;
	const body = new ReadableStream<Uint8Array>({
		start: (value) => {
			controller = value;
		},
	});
	const events = yield* Queue.unbounded<string>();
	const fiber = yield* openEventStream(
		() => Promise.resolve({ body, ok: true, status: 200 }),
		"https://ryot.example/api/events",
		{},
		(_type, data) => {
			Queue.offerUnsafe(events, data);
		},
	).pipe(Effect.forkChild);
	const deliver = Effect.fnUntraced(function* (text: string) {
		controller?.enqueue(encoder.encode(text));
		const data = yield* Queue.take(events);
		yield* Effect.yieldNow;
		return data;
	});
	return { fiber, deliver };
});

describe("event stream", () => {
	it.effect(
		"closes a stream that misses two heartbeats and keeps one that receives them",
		() =>
			Effect.gen(function* () {
				const { fiber, deliver } = yield* openTestStream();
				expect(yield* deliver("event: first\ndata: 1\n\n")).toBe("1");

				yield* TestClock.adjust(Duration.times(EVENT_STREAM_HEARTBEAT_INTERVAL, 2));
				expect(yield* deliver(": ping\n\nevent: second\ndata: 2\n\n")).toBe("2");
				yield* TestClock.adjust(Duration.times(EVENT_STREAM_HEARTBEAT_INTERVAL, 2));
				expect(fiber.pollUnsafe()).toBeUndefined();

				yield* TestClock.adjust(EVENT_STREAM_HEARTBEAT_INTERVAL);
				const failure = Option.getOrUndefined(Exit.findErrorOption(yield* Fiber.await(fiber)));
				expect(failure).toBeInstanceOf(EventStreamClosed);
				expect(failure?.cause).toBe("event stream went idle");
			}),
		testTimeout,
	);
});
