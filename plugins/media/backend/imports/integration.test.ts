import { expect } from "bun:test";

import { driveWorkflowReplay, makeWorkflowReplayHost } from "@ryot-io/plugin-backend-sdk/testing";
import type {
	WorkflowReplayEnvelope,
	WorkflowReplayJournalEntry,
} from "@ryot-io/plugin-backend-sdk/workflow/protocol";
import type { JsonValue } from "@ryot-io/plugin-kit/schema";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { mediaImportTestCommand } from "./ingestion.test-support";
import workflow from "./integration.sandbox";

const runIntegration = (integrationScriptSlug: string, application: JsonValue) =>
	Effect.gen(function* () {
		const input = {
			runId: "run",
			source: "spotify",
			sourcePayloadHandle: "settings",
			command: mediaImportTestCommand("provider"),
			plan: {
				operation: "integration",
				selection: { "integration-adapter": integrationScriptSlug },
			},
		};
		const journal: WorkflowReplayJournalEntry[] = [];
		let checkpoint: JsonValue | undefined;
		const record = (request: WorkflowReplayEnvelope["requests"][number], value: JsonValue) =>
			journal.push({ value, request });
		const requests: Array<WorkflowReplayEnvelope["requests"][number]> = [];
		for (;;) {
			const envelope = yield* workflow.run(
				input,
				{ ...makeWorkflowReplayHost(journal), ...(checkpoint === undefined ? {} : { checkpoint }) },
				{ metadata: {}, sandboxScriptId: "media-integration" },
			);
			if (envelope.state === "checkpoint") {
				checkpoint = envelope.checkpoint;
				journal.length = 0;
				continue;
			}
			if (envelope.state !== "pending") {
				return { envelope, requests };
			}
			const request = envelope.requests[journal.length];
			assert(request);
			requests.push(request);
			if (request.kind === "activity") {
				if (request.args.scriptSlug === "import.control") {
					record(request, {
						next: null,
						entries: [],
						settings: { integrationScriptSlug, integrationContext: { marker: "admitted" } },
					});
				} else {
					expect(request.args.scriptSlug).toBe("integration.reconcile-inventory");
					record(request, { done: true });
				}
			} else {
				assert(request.kind === "child");
				if (request.name === "seal") {
					record(request, { summary: [], sealed: true });
				} else if (request.name.startsWith("collection:")) {
					expect(request.args.input).toMatchObject({
						page: 0,
						carry: null,
						integrationScriptSlug,
						integrationContext: { marker: "admitted" },
					});
					record(request, {
						page: 1,
						done: true,
						carry: null,
						ordinal: 65,
						run: { pages: 1, prefix: "integration-source-0" },
					});
				} else if (request.name.startsWith("application:")) {
					expect(request.args.input).toMatchObject({
						integrationScriptSlug,
						integrationContext: { marker: "admitted" },
						run: { pages: 1, prefix: "integration-source-0" },
					});
					record(request, application);
				} else if (request.name.startsWith("progress:")) {
					record(request, { recorded: true });
				} else {
					expect(request.args.workflowSlug).toBe("kernel:process-import-chunks");
					record(request, {
						handle: "page-0",
						inputFingerprint: "fingerprint",
						captureId: "integration-source-0-0",
					});
				}
			}
		}
	});

const application = (fields: { issues: JsonValue[]; incomplete: boolean }) => ({
	...fields,
	page: 1,
	batch: 1,
	offset: 0,
	done: true,
	ordinal: 67,
	itemIndex: 1,
	dedupKey: null,
});

it.live(
	"collects the admitted integration once and applies captures through integration segments",
	() =>
		Effect.gen(function* () {
			const { envelope, requests } = yield* runIntegration(
				"integration.spotify",
				application({ issues: [], incomplete: false }),
			);
			expect(envelope.state).toBe("completed");
			expect(
				requests.filter(
					(request) => request.kind === "child" && request.name.startsWith("collection:"),
				),
			).toHaveLength(1);
			expect(
				requests.filter(
					(request) =>
						request.kind === "child" && request.args.workflowSlug === "media-import-collection",
				),
			).toHaveLength(0);
		}),
	testTimeout,
);

it.live.each([
	{ reconciles: true, incomplete: false },
	{ incomplete: true, reconciles: false },
])(
	"reconciles an inventory despite unmatched items only when every observed copy was saved: %o",
	({ incomplete, reconciles }) =>
		Effect.gen(function* () {
			const { envelope, requests } = yield* runIntegration(
				"integration.jellyfin-inventory",
				application({
					incomplete,
					issues: [
						{
							severity: "error",
							attribution: null,
							id: "unmatched-episode",
							recordKind: "media-copy",
							operationId: "unmatched-episode",
							reason: { key: null, code: "provider-resolution-failed" },
						},
					],
				}),
			);
			expect(envelope.state).toBe("completed");
			expect(
				requests.some(
					(request) =>
						request.kind === "activity" &&
						request.args.scriptSlug === "integration.reconcile-inventory",
				),
			).toBe(reconciles);
		}),
	testTimeout,
);

it.live(
	"rejects a collector that differs from the accepted plan before collection",
	() =>
		Effect.gen(function* () {
			const input = {
				runId: "run",
				source: "spotify",
				sourcePayloadHandle: "settings",
				command: mediaImportTestCommand("provider"),
				plan: {
					operation: "integration",
					selection: { "integration-adapter": "integration.spotify" },
				},
			};
			const initial = yield* workflow.run(input, makeWorkflowReplayHost([]), {
				metadata: {},
				sandboxScriptId: "media-integration",
			});
			assert(initial.state === "pending");
			const request = initial.requests[0];
			assert(request);
			const envelope = yield* workflow.run(
				input,
				makeWorkflowReplayHost([
					{
						request,
						value: {
							next: null,
							entries: [],
							settings: {
								integrationContext: {},
								integrationScriptSlug: "integration.youtube-music",
							},
						},
					},
				]),
				{ metadata: {}, sandboxScriptId: "media-integration" },
			);
			assert(envelope.state === "failed");
			expect(envelope.error).toContain(
				"Media integration plan does not match its admitted collector",
			);
		}),
	testTimeout,
);

it.live(
	"reports a collector-wide parse failure without assigning it to a record",
	() =>
		Effect.gen(function* () {
			const input = {
				runId: "run",
				source: "kodi",
				sourcePayloadHandle: "settings",
				command: mediaImportTestCommand("provider"),
				plan: {
					operation: "integration",
					selection: { "integration-adapter": "integration.kodi" },
				},
			};
			const values: JsonValue[] = [
				{
					next: null,
					entries: [],
					settings: { integrationContext: {}, integrationScriptSlug: "integration.kodi" },
				},
				{
					page: 1,
					run: null,
					done: true,
					carry: null,
					ordinal: 65,
					sourceFailure: "input-transformation-failed",
				},
				{ summary: [], sealed: true },
			];
			let next = 0;
			const envelope = yield* driveWorkflowReplay(workflow.run, input, () => {
				const value = values[next++];
				assert(value !== undefined);
				return value;
			});
			assert(envelope.state === "completed");
			expect(envelope.output).toEqual({
				summary: [],
				issues: [
					{
						severity: "error",
						attribution: null,
						operationId: null,
						recordKind: "source",
						id: "integration-source-failure:0",
						reason: { key: null, code: "input-transformation-failed" },
					},
				],
			});
		}),
	testTimeout,
);
