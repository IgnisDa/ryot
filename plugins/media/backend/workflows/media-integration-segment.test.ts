import { expect } from "bun:test";

import { genericImportKernelInputSchema } from "@ryot-io/plugin-backend-sdk/imports";
import { makeWorkflowReplayHost } from "@ryot-io/plugin-backend-sdk/testing";
import type {
	WorkflowReplayEnvelope,
	WorkflowReplayJournalEntry,
} from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect, Schema } from "effect";

import { mediaImportTestCommand } from "../imports/ingestion.test-support";
import workflow from "./media-integration-segment.sandbox";

const issue = (code: string) => ({
	id: code,
	operationId: code,
	severity: "error",
	attribution: null,
	recordKind: "media-copy",
	reason: { code, key: null },
});

it.live.each([
	{ issues: [], incomplete: false },
	{ incomplete: false, issues: [issue("provider-resolution-failed")] },
	{ incomplete: true, issues: [issue("source-fetch-failed")] },
	{ incomplete: true, issues: [issue("database-commit-failed")] },
])(
	"applies multiple batches and continues the same provider with only confirmed event outcomes: %o",
	({ issues, incomplete }) =>
		Effect.gen(function* () {
			const journal: WorkflowReplayJournalEntry[] = [];
			const record = (request: WorkflowReplayEnvelope["requests"][number], value: JsonValue) =>
				journal.push({ value, request });
			const requests: Array<WorkflowReplayEnvelope["requests"][number]> = [];
			const input = {
				page: 0,
				batch: 0,
				offset: 0,
				ordinal: 64,
				itemIndex: 0,
				runId: "run",
				openDay: null,
				dedupKey: null,
				issueLimit: 1000,
				run: { pages: 2, prefix: "source" },
				command: mediaImportTestCommand("provider"),
				integrationScriptSlug: "integration.spotify",
			};
			const confirmations = [
				[
					{
						reason: null,
						result: "created",
						operationId: "original-event-1",
						attribution: {
							sourceLabel: "First",
							sourceIdentifier: "track-1",
							recordId: "provider-record-1",
						},
					},
				],
				[
					{
						result: "skipped",
						operationId: "original-event-2",
						reason: { key: null, code: "policy" },
						attribution: {
							sourceLabel: "Second",
							sourceIdentifier: "track-2",
							recordId: "provider-record-2",
						},
					},
				],
			];
			let prepared = 0;
			let applied = 0;
			let envelope: WorkflowReplayEnvelope;
			for (;;) {
				envelope = yield* workflow.run(input, makeWorkflowReplayHost(journal), {
					metadata: {},
					sandboxScriptId: "media-application",
				});
				if (envelope.state !== "pending") {
					break;
				}
				const request = envelope.requests[journal.length];
				assert(request);
				requests.push(request);
				if (request.kind === "activity") {
					if (request.args.scriptSlug === "import.read-batch") {
						record(request, {
							offset: 10,
							done: true,
							openDay: null,
							dedupKey: null,
							itemIndex: prepared,
							chunkHandles: [`source-batch-${prepared++}`],
							batch: {
								failures: [],
								totalItems: 0,
								shortVideos: [],
								entityGroups: [],
								recordedCopies: [],
							},
						});
					} else if (request.args.scriptSlug === "import.write-chunks") {
						record(request, { chunkHandles: [`writes-${applied}`] });
					} else {
						expect(request.args.scriptSlug).toBe("integration.spotify");
						expect(request.args.input).toEqual<unknown>({
							ingestionConfirmation: {
								part: 0,
								final: true,
								runId: "run",
								batchId: `media-${applied - 1}`,
								confirmed: confirmations[applied - 1],
								inputFingerprint: `fingerprint-${applied - 1}`,
							},
						});
						record(request, { chunkHandles: [] });
					}
				} else {
					assert(request.kind === "child");
					expect(request.args.workflowSlug).toBe("kernel:process-import-chunks");
					const { operation } = yield* Schema.decodeUnknownEffect(genericImportKernelInputSchema)(
						request.args.input,
					);
					if (operation.action === "capture") {
						record(request, {
							handle: operation.handle,
							captureId: operation.captureId,
							inputFingerprint: `fingerprint-${applied}`,
						});
					} else {
						expect(operation.action).toBe("apply");
						record(request, {
							summary: [],
							issues: applied ? issues : [],
							confirmed: confirmations[applied++] ?? [],
						});
					}
				}
			}
			assert(envelope.state === "completed");
			expect(envelope.output).toMatchObject({ incomplete });
			expect(prepared).toBe(2);
			expect(applied).toBe(2);
			expect(
				requests.filter(
					(request) =>
						request.kind === "activity" && request.args.scriptSlug === "integration.spotify",
				),
			).toHaveLength(2);
			for (const request of requests) {
				if (request.kind === "child") {
					expect(
						(yield* Schema.decodeUnknownEffect(genericImportKernelInputSchema)(request.args.input))
							.command,
					).toEqual(input.command);
				}
			}
		}),
	testTimeout,
);
