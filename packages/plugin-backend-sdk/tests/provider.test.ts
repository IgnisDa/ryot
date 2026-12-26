import { describe, expect, test } from "bun:test";

import {
	decodeOffsetContinuation,
	offsetCoverage,
	providerDetailsResultSchema,
	providerRelatedInputSchema,
	providerRelatedResultSchema,
} from "@ryot-io/plugin-backend-sdk/provider";
import { Effect, Option, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

describe("provider related pages", () => {
	const group = {
		entities: [],
		direction: "outgoing" as const,
		coverage: { status: "complete" },
		synchronization: "authoritative" as const,
		relationshipSchemaSlug: "company-to-record",
	};
	const details = (continuation: unknown) => ({
		properties: {},
		name: "Company",
		relatedEntityGroups: [{ ...group, coverage: { continuation, status: "more" as const } }],
	});

	it.effect(
		"accepts a group continuation up to 4 KiB encoded and rejects larger ones",
		() =>
			Effect.gen(function* () {
				const fits = { cursor: "a".repeat(4 * 1024 - '{"cursor":""}'.length) };
				expect(
					yield* Schema.decodeUnknownEffect(providerDetailsResultSchema)(details(fits)),
				).toMatchObject({
					relatedEntityGroups: [{ coverage: { status: "more", continuation: fits } }],
				});
				expect(
					(yield* Effect.flip(
						Schema.decodeUnknownEffect(providerDetailsResultSchema)(
							details({ cursor: "a".repeat(4 * 1024) }),
						),
					)).message,
				).toContain("at most 4096 bytes");
				expect(
					(yield* Effect.flip(
						Schema.decodeEffect(providerRelatedResultSchema)({
							entities: [],
							coverage: { status: "more", continuation: { cursor: "a".repeat(4 * 1024) } },
						}),
					)).message,
				).toContain("at most 4096 bytes");
				expect(
					(yield* Effect.flip(
						Schema.decodeEffect(providerRelatedInputSchema)({
							properties: {},
							direction: "outgoing",
							externalId: "company-1",
							entitySchemaSlug: "company",
							relationshipSchemaSlug: "company-to-record",
							continuation: { cursor: "a".repeat(4 * 1024) },
						}),
					)).message,
				).toContain("at most 4096 bytes");
			}),
		testTimeout,
	);
});

describe("provider paging", () => {
	test("round-trips offset coverage and rejects offsets past the total", () => {
		const coverage = offsetCoverage({ total: 40, nextOffset: 20 });
		expect(offsetCoverage({ total: 40, nextOffset: null })).toEqual({ status: "complete" });
		expect(coverage.status === "more" && decodeOffsetContinuation(coverage.continuation)).toEqual(
			Option.some({ total: 40, offset: 20 }),
		);
		expect(decodeOffsetContinuation({ offset: 5, total: null })).toEqual(
			Option.some({ offset: 5, total: null }),
		);
		expect(Option.isNone(decodeOffsetContinuation({ total: 4, offset: 5 }))).toBe(true);
	});
});
