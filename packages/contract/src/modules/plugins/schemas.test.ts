import { describe, expect } from "bun:test";

import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { limitPluginDiagnostics, type PluginDiagnostic, PluginRequestError } from "./schemas";

const diagnostic = (message: string): PluginDiagnostic => ({
	message,
	line: 12,
	column: 4,
	code: "TS2322",
	phase: "compile",
	severity: "error",
	file: "backend/operations/search.ts",
});
const buildFailure = (diagnostics: readonly PluginDiagnostic[]) => ({
	_tag: "PluginRequestError",
	reason: { diagnostics, code: "build-failed" },
});
const decodeRequestError = Schema.decodeUnknownEffect(PluginRequestError);

describe("plugin diagnostics", () => {
	it.effect(
		"rejects build failures with more than 100 diagnostics or 256 KiB of them",
		() =>
			Effect.gen(function* () {
				const located = buildFailure([diagnostic("Type 'string' is not assignable.")]);
				expect(yield* decodeRequestError(located)).toMatchObject(located);
				yield* Effect.flip(decodeRequestError(buildFailure(Array(101).fill(diagnostic("x")))));
				yield* Effect.flip(
					decodeRequestError(buildFailure(Array(3).fill(diagnostic("x".repeat(100 * 1024))))),
				);
				yield* Effect.flip(decodeRequestError(buildFailure([{ ...diagnostic("x"), line: 0 }])));
			}),
		testTimeout,
	);

	it.effect(
		"keeps the leading diagnostics that fit the wire bounds",
		() =>
			Effect.gen(function* () {
				const many = Array.from({ length: 150 }, (_, index) => diagnostic(`issue ${index}`));
				expect(limitPluginDiagnostics(many)).toEqual(many.slice(0, 100));

				const large = Array.from({ length: 4 }, (_, index) =>
					diagnostic(`${index}${"x".repeat(100 * 1024)}`),
				);
				const kept = limitPluginDiagnostics(large);
				expect(kept).toEqual(large.slice(0, 2));
				yield* decodeRequestError(buildFailure(kept));
			}),
		testTimeout,
	);
});
