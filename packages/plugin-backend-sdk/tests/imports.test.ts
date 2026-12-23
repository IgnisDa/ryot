import { expect } from "bun:test";

import {
	genericImportChunkOperationIds,
	genericImportChunkSchema,
	genericImportKernelInputSchema,
	zonedWallClockToUtc,
} from "@ryot-io/plugin-backend-sdk/imports";
import { DateTime, Effect, Option, Schema } from "@ryot-io/plugin-kit/effect";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";

it.effect(
	"rejects chunks whose failures repeat an operation or reuse an intent operation",
	() =>
		Effect.gen(function* () {
			const failure = {
				itemIndex: 0,
				recordKind: "entry",
				sourceLabel: "Note",
				sourceIdentifier: "20",
				unit: { key: "test.entries" },
			};
			const decode = Schema.decodeUnknownEffect(genericImportChunkSchema);
			const item = {
				events: [],
				itemIndex: 0,
				relationships: [],
				recordId: "record",
				sourceLabel: "Note",
				sourceIdentifier: "20",
				subjectEntityAlias: "item",
				entities: [
					{
						name: "Note",
						alias: "item",
						properties: {},
						operationId: "entity",
						entitySchemaSlug: "task",
					},
				],
			};

			expect(
				genericImportChunkOperationIds({
					items: [item],
					failures: [{ ...failure, operationId: "failed" }],
				}),
			).toEqual(["entity", "failed"]);
			expect(
				(yield* Effect.flip(
					decode({
						items: [],
						failures: [
							{ ...failure, operationId: "same" },
							{ ...failure, operationId: "same" },
						],
					}),
				)).message,
			).toContain("Ingestion chunk identities must be unique and bounded");
			expect(
				(yield* Effect.flip(
					decode({ items: [item], failures: [{ ...failure, operationId: "entity" }] }),
				)).message,
			).toContain("Ingestion chunk identities must be unique and bounded");
		}),
	testTimeout,
);

it.effect(
	"requires kernel import commands to carry matching import attribution",
	() =>
		Effect.gen(function* () {
			const input = {
				runId: "run-1",
				operation: { action: "seal" },
				command: {
					accountUserId: "user-1",
					occurredAt: "2026-01-01T00:00:00.000Z",
					itemIdentity: '["integration-run","run-1"]',
					causation: {
						depth: 0,
						parentRunId: null,
						lane: "background",
						executionId: "run-1",
						importRunId: "run-1",
						source: "integration",
						parentTriggerId: null,
						rootExecutionId: "run-1",
						integrationId: "integration-1",
						initiator: { id: "integration-1", kind: "integration" },
					},
				},
			};

			expect(
				yield* Schema.decodeUnknownEffect(genericImportKernelInputSchema)(input),
			).toEqual<unknown>(input);
			expect(
				(yield* Effect.flip(
					Schema.decodeUnknownEffect(genericImportKernelInputSchema)({
						...input,
						command: {
							...input.command,
							causation: { ...input.command.causation, importRunId: "another-run" },
						},
					}),
				)).message,
			).toContain("Generic import command attribution does not match the import run");
		}),
	testTimeout,
);

const newYorkUtc = (wallClock: string) =>
	Option.map(zonedWallClockToUtc(wallClock, "America/New_York"), DateTime.formatIso);

it("converts zoned wall clocks to UTC and rejects skipped or invalid local times", () => {
	expect(newYorkUtc("2026-06-01T08:00")).toEqual(Option.some("2026-06-01T12:00:00.000Z"));
	expect(newYorkUtc("2026-06-01")).toEqual(Option.some("2026-06-01T04:00:00.000Z"));
	expect(newYorkUtc("2026-11-01T01:30:00")).toEqual(Option.some("2026-11-01T05:30:00.000Z"));
	expect(Option.isNone(newYorkUtc("2026-03-08T02:30:00"))).toBe(true);
	expect(Option.isNone(newYorkUtc("2026-02-30T08:00:00"))).toBe(true);
	expect(Option.isNone(newYorkUtc("2026-06-01T08:00:00Z"))).toBe(true);
});
