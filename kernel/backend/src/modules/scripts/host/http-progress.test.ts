import { expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { ScriptInlineProgress } from "./http-progress";
import { httpProgressPhases } from "./http-progress.test-support";

const declaration = { requests: 1, intervalMs: 1_000, key: "catalog.api" };
const progress = {
	attempt: 1,
	networkAttempt: 2,
	transientRetry: 1,
	admissionAttempt: 2,
	coordinationAttempt: 1,
	coordinationBackoffAttempt: 0,
	current: { hop: 1, headers: {}, method: "GET", url: "https://api.example.com/next" },
};

const phases = httpProgressPhases(declaration);

it.effect.each(phases)(
	"retains the prepared hop and required $_tag phase data through the inline boundary",
	(phase) =>
		Effect.gen(function* () {
			const entry: ScriptInlineProgress = {
				_tag: "Http",
				progress: { ...progress, phase },
				request: {
					index: 0,
					kind: "host",
					name: "httpCall",
					args: { capability: "httpCall", args: ["POST", "https://api.example.com/start"] },
				},
			};
			const boundary = Schema.fromJsonString(ScriptInlineProgress);
			const encoded = yield* Schema.encodeEffect(boundary)(entry);
			expect(yield* Schema.decodeEffect(boundary)(encoded)).toEqual(entry);
		}),
	testTimeout,
);
