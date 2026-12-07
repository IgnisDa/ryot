import { pluginConfigEnvironmentKey } from "@ryot-app/contract/modules/plugins/plugin-config";
import { EntitySchemaSlug, ImportRunId } from "@ryot-app/contract/schema/brands";
import { stopTestProcess } from "@ryot-app/testing/process";
import { randomUuid } from "@ryot-app/testing/random";
import { Effect } from "effect";
import getPort from "get-port";

import {
	type Client,
	createAuthenticatedClient,
	createIntegration,
	encodePluginSourceFiles,
	getImportRun,
	installTestSupportSystemPlugin,
	listImportedEntityNames,
	pollImportRunUntilTerminal,
	pollUntil,
	sendDataWebhook,
	testPluginManifest,
	testPluginPackageId,
} from "~/fixtures/kernel";
import { checkpointWaitSource } from "~/fixtures/kernel/checkpoint-wait";
import { manifestText } from "~/fixtures/kernel/manifest-text";
import { describe, expect, it } from "~/support/effect-test";
import { buildApiEnv, startApiProcess, startCoreTestInfrastructure } from "~/support/provisioning";

const CONFIG_KEY = "fixtureValue";
const OLD_CONFIG_VALUE = "old-value";
const NEW_CONFIG_VALUE = "new-value";
const S3_BUCKET_NAME = "ryot-import-durability-test";

const nativeEntities = (prefix: string) =>
	Array.from({ length: 120 }, (_, index) => ({
		properties: {},
		key: `record-${index}`,
		kind: "custom" as const,
		name: `${prefix} ${String(index).padStart(3, "0")}`,
		entitySchema: { owner: { kind: "kernel" as const }, slug: EntitySchemaSlug.make("collection") },
	}));

const importWorkflowSource = (
	workflowScriptSlug: string,
	activityScriptSlug: string,
	workflowSlug: string,
) => `
import {
  genericImportActivityReference,
  genericImportCaptureReference,
  genericImportSealReference,
  genericImportWorkflowInputSchema,
  genericImportWorkflowResultSchema,
} from "@ryot-app/plugin-backend-sdk/imports";
import { Effect, defineOperationReference, defineWorkflow } from "@ryot-app/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-app/plugin-kit/effect";

const checkConfig = defineOperationReference({
  output: Schema.Null,
  input: Schema.Struct({ expectedValue: Schema.String }),
  operationSlug: ${JSON.stringify(activityScriptSlug)},
});

const readSource = defineOperationReference({
  input: Schema.Struct({ artifactHandle: Schema.String }),
  output: Schema.Struct({ expectedValue: Schema.String, delayMs: Schema.Int }),
  operationSlug: ${JSON.stringify(`${activityScriptSlug}-read`)},
});

const wait = defineOperationReference({ input: Schema.Int, output: Schema.Null, operationSlug: ${JSON.stringify(`${activityScriptSlug}-wait`)} });

export default defineWorkflow({
  name: "E2E durable import",
  slug: ${JSON.stringify(workflowScriptSlug)},
  input: genericImportWorkflowInputSchema,
  output: genericImportWorkflowResultSchema,
  checkpoint: Schema.Struct({ expectedValue: Schema.String, remainingMs: Schema.Int }),
  run: (input, replay, checkpoint) =>
    Effect.gen(function* () {
      if (input.plan.operation !== ${JSON.stringify(workflowSlug)}) {
        return yield* Effect.fail(new Error("Import used an unexpected accepted plan"));
      }
      const attribution = { runId: input.runId, command: input.command };
      if (checkpoint === null) {
       const sourcePayload = yield* replay.activity("read-source", readSource, {
         artifactHandle: input.sourcePayloadHandle,
       });

      yield* replay.child("capture-source", genericImportCaptureReference, {
        ...attribution,
        operation: {
          action: "capture",
          phase: "collection",
          ordinal: 0,
          captureId: "source-payload",
          handle: input.sourcePayloadHandle,
          checkpoint: { stage: "source-payload", source: input.source },
        },
      });
      yield* replay.child("record-reading", genericImportActivityReference, {
        ...attribution,
        operation: {
          action: "activity",
          activity: {
            id: "source-payload",
            kind: "reading",
            unit: "records",
            completed: 0,
            lastAdvancedAt: input.command.occurredAt,
             exactTotal: 1,
            wait: null,
            batchId: null,
            parentId: null,
            state: "running",
          },
        },
      });

      return yield* replay.save({ expectedValue: sourcePayload.expectedValue, remainingMs: sourcePayload.delayMs });
      }
      if (checkpoint.remainingMs > 0) {
        yield* replay.activity("wait", wait, checkpoint.remainingMs);
        return yield* replay.save({ ...checkpoint, remainingMs: Math.max(0, checkpoint.remainingMs - 1000) });
      }
       yield* replay.activity("check-pinned-config", checkConfig, {
         expectedValue: checkpoint.expectedValue,
       });
       yield* replay.child("record-reading-complete", genericImportActivityReference, {
         ...attribution,
         operation: {
           action: "activity",
           activity: {
             id: "source-payload", kind: "reading", unit: "records", completed: 1,
             lastAdvancedAt: input.command.occurredAt, exactTotal: 1,
             wait: null, batchId: null, parentId: null, state: "completed",
           },
         },
       });
      const sealed = yield* replay.child("seal-import", genericImportSealReference, {
        ...attribution,
        operation: { action: "seal" },
      });
      return { output: { summary: sealed.summary, issues: [] } };
    }),
});
`;

const configActivitySource = (activityScriptSlug: string) => `
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

export default defineOperation({
  name: "E2E durable import config check",
  slug: ${JSON.stringify(activityScriptSlug)},
  output: Schema.Null,
  input: Schema.Struct({ expectedValue: Schema.String }),
  run: (input, host) =>
    Effect.gen(function* () {
      const config = yield* host.getPluginConfig({ required: [${JSON.stringify(CONFIG_KEY)}] });
      if (config[${JSON.stringify(CONFIG_KEY)}] !== input.expectedValue) {
        return yield* Effect.fail(new Error("Import used an unexpected plugin configuration"));
      }
      return { output: null };
    }),
});
`;

const readSourceActivity = (activityScriptSlug: string) => `
import { Effect, Schema } from "@ryot-app/plugin-kit/effect";
import { readArtifact } from "@ryot-app/plugin-backend-sdk/filesystem";
import { defineOperation } from "@ryot-app/plugin-backend-sdk/operation";

const sourceSchema = Schema.Struct({ expectedValue: Schema.String, delayMs: Schema.Int });
export default defineOperation({
  name: "E2E durable import source read",
  slug: ${JSON.stringify(`${activityScriptSlug}-read`)},
  input: Schema.Struct({ artifactHandle: Schema.String }),
  output: sourceSchema,
  run: () => Effect.gen(function* () {
    return {
      output: yield* Schema.decodeEffect(Schema.fromJsonString(sourceSchema))(
        new TextDecoder("utf-8", { fatal: true }).decode(yield* readArtifact),
      ),
    };
  }),
});
`;

const waitForRunningImport = (client: Client, runId: string) =>
	pollUntil(
		`Import run '${runId}' to start`,
		Effect.gen(function* () {
			const run = (yield* getImportRun(client, runId, undefined, 10)).run;
			return run?.status === "running" &&
				run.activities.some(({ id, state }) => id === "source-payload" && state === "running")
				? run
				: null;
		}),
	);

describe("isolated import durability", () => {
	it.live(
		"pins configuration and preserves cancellation across API restarts",
		() =>
			Effect.gen(function* () {
				const infrastructure = yield* startCoreTestInfrastructure({ bucketName: S3_BUCKET_NAME });
				const port = yield* Effect.promise(() => getPort());
				const origin = `http://127.0.0.1:${port}`;
				const suffix = yield* randomUuid;
				const pluginSlug = `e2e-import-durability-${suffix}`;
				const pluginPackageId = testPluginPackageId();
				const sourceSlug = `e2e_import_durability_${suffix.replaceAll("-", "_")}`;
				const workflowSlug = `durable-import-${suffix}`;
				const workflowScriptSlug = `workflow.e2e-durable-import-${suffix}`;
				const activityScriptSlug = `import.e2e-durable-config-${suffix}`;
				const workflowEntry = "backend/scripts/durable-import.sandbox.ts";
				const activityEntry = "backend/scripts/durable-config.sandbox.ts";
				const configEnvironmentKey = pluginConfigEnvironmentKey(pluginPackageId, CONFIG_KEY);

				const apiEnv = (label: string, configValue: string) =>
					buildApiEnv({
						port,
						label,
						frontendUrl: origin,
						dbUrl: infrastructure.dbUrl,
						s3BucketName: S3_BUCKET_NAME,
						s3Endpoint: infrastructure.s3Endpoint,
						extraEnv: { [configEnvironmentKey]: configValue },
					});
				const startApi = (label: string, configValue: string) =>
					startApiProcess(apiEnv(label, configValue), label);

				const processA = yield* startApi("Import Durability API A", OLD_CONFIG_VALUE);
				const pluginManifest = testPluginManifest({
					pluginSlug,
					packageId: pluginPackageId,
					workflows: [{ slug: workflowSlug, scriptSlug: workflowScriptSlug }],
					configSchema: {
						unknownKeys: "strict",
						fields: {
							[CONFIG_KEY]: {
								type: "string",
								validation: { required: true },
								label: manifestText("Fixture value"),
								description: "Configuration pinned by the durable import run",
							},
						},
					},
					importSources: [
						{
							workflowSlug,
							slug: sourceSlug,
							name: manifestText("E2E durable import"),
							description: manifestText("Exercise import recovery and configuration pinning"),
							inputSchema: {
								unknownKeys: "strict",
								fields: {
									expectedValue: {
										type: "string",
										validation: { required: true },
										label: manifestText("Expected value"),
										description: "Expected pinned configuration value",
									},
									delayMs: {
										type: "integer",
										label: manifestText("Delay"),
										validation: { minimum: 0, required: true },
										description: "Checkpointed wait before reading configuration",
									},
								},
							},
						},
					],
					scripts: [
						{
							capabilities: [],
							kind: "operation",
							name: "Checkpoint wait",
							requiredPluginConfigKeys: [],
							slug: `${activityScriptSlug}-wait`,
							entry: "backend/scripts/wait.sandbox.ts",
						},
						{
							kind: "operation",
							requiredPluginConfigKeys: [],
							capabilities: ["artifact-read"],
							slug: `${activityScriptSlug}-read`,
							name: "E2E durable import source read",
							entry: "backend/scripts/read-source.sandbox.ts",
						},
						{
							kind: "workflow",
							capabilities: [],
							entry: workflowEntry,
							slug: workflowScriptSlug,
							name: "E2E durable import",
							requiredPluginConfigKeys: [],
						},
						{
							kind: "operation",
							entry: activityEntry,
							slug: activityScriptSlug,
							capabilities: ["getPluginConfig"],
							requiredPluginConfigKeys: [CONFIG_KEY],
							name: "E2E durable import config check",
						},
					],
				});
				const plugin = yield* installTestSupportSystemPlugin({
					target: processA.target,
					manifest: pluginManifest,
					files: encodePluginSourceFiles({
						[activityEntry]: configActivitySource(activityScriptSlug),
						"backend/scripts/read-source.sandbox.ts": readSourceActivity(activityScriptSlug),
						"backend/scripts/wait.sandbox.ts": checkpointWaitSource(`${activityScriptSlug}-wait`),
						[workflowEntry]: importWorkflowSource(
							workflowScriptSlug,
							activityScriptSlug,
							workflowSlug,
						),
					}),
				});

				const { client } = yield* createAuthenticatedClient(processA.target);
				const oldRun = yield* client.call((c) =>
					c.imports.createRun({
						payload: {
							delayMs: 30_000,
							expectedValue: OLD_CONFIG_VALUE,
							source: { slug: sourceSlug, owner: { kind: "plugin", pluginId: plugin.pluginId } },
						},
					}),
				);
				yield* waitForRunningImport(client, oldRun.id);
				yield* Effect.sleep(1_000);
				expect((yield* getImportRun(client, oldRun.id, undefined, 10)).run?.status).toBe("running");
				const nativeIntegration = yield* createIntegration(client, {
					providerSpecifics: {},
					provider: { slug: "data-json", owner: { kind: "kernel" } },
				});
				const nativeDocument = {
					events: [],
					relationships: [],
					entities: nativeEntities("Native durable record"),
				};
				const nativeRunId = yield* sendDataWebhook(
					client,
					nativeIntegration,
					nativeDocument,
					"native-restart",
				);
				yield* pollUntil(
					"native import to commit before restart",
					Effect.gen(function* () {
						const run = (yield* getImportRun(client, nativeRunId, undefined, 10)).run;
						return run?.summary.some(
							({ unit, counts }) => unit === "entities" && counts.created > 0,
						)
							? run
							: null;
					}),
				);
				expect((yield* getImportRun(client, nativeRunId, undefined, 10)).run?.status).toBe(
					"running",
				);

				yield* stopTestProcess(processA);
				const processB = yield* startApi("Import Durability API B", NEW_CONFIG_VALUE);
				expect(yield* pollImportRunUntilTerminal(client, nativeRunId)).toMatchObject({
					status: "completed",
					summary: [
						{
							unit: "entities",
							recordKind: "entity",
							counts: { updated: 0, skipped: 0, created: 120, unchanged: 0, unsuccessful: 0 },
						},
					],
				});
				const nativeNames = yield* listImportedEntityNames(client, "collection");
				expect(nativeNames).toHaveLength(100);
				expect(new Set(nativeNames).size).toBe(100);
				expect(
					yield* sendDataWebhook(client, nativeIntegration, nativeDocument, "native-restart"),
				).toBe(nativeRunId);
				expect(yield* pollImportRunUntilTerminal(client, oldRun.id)).toMatchObject({
					summary: [],
					status: "completed",
					failureReason: null,
					activities: [
						{
							completed: 1,
							exactTotal: 1,
							kind: "reading",
							unit: "records",
							state: "completed",
							id: "source-payload",
						},
					],
				});

				const newRun = yield* client.call((c) =>
					c.imports.createRun({
						payload: {
							delayMs: 250,
							expectedValue: NEW_CONFIG_VALUE,
							source: { slug: sourceSlug, owner: { kind: "plugin", pluginId: plugin.pluginId } },
						},
					}),
				);
				expect(yield* pollImportRunUntilTerminal(client, newRun.id)).toMatchObject({
					summary: [],
					status: "completed",
					failureReason: null,
					activities: [
						{
							completed: 1,
							exactTotal: 1,
							kind: "reading",
							unit: "records",
							state: "completed",
							id: "source-payload",
						},
					],
				});

				const cancelledRun = yield* client.call((c) =>
					c.imports.createRun({
						payload: {
							delayMs: 120_000,
							expectedValue: NEW_CONFIG_VALUE,
							source: { slug: sourceSlug, owner: { kind: "plugin", pluginId: plugin.pluginId } },
						},
					}),
				);
				yield* waitForRunningImport(client, cancelledRun.id);
				yield* Effect.sleep(1_000);
				expect((yield* getImportRun(client, cancelledRun.id, undefined, 10)).run?.status).toBe(
					"running",
				);

				yield* stopTestProcess(processB);
				yield* startApi("Import Durability API C", NEW_CONFIG_VALUE);
				yield* client.call((c) =>
					c.imports.cancelRun({ params: { runId: ImportRunId.make(cancelledRun.id) } }),
				);
				const cancelled = yield* pollImportRunUntilTerminal(client, cancelledRun.id);
				expect(cancelled).toMatchObject({ summary: [], status: "cancelled", failureReason: null });
				expect(cancelled.finishedAt).not.toBeNull();
				const nativeCancelledRunId = yield* sendDataWebhook(
					client,
					nativeIntegration,
					{ ...nativeDocument, entities: nativeEntities("Native cancelled record") },
					"native-cancel",
				);
				yield* pollUntil(
					"native import to commit before cancellation",
					Effect.gen(function* () {
						const run = (yield* getImportRun(client, nativeCancelledRunId, undefined, 10)).run;
						return run?.summary.some(
							({ unit, counts }) => unit === "entities" && counts.created > 0,
						)
							? run
							: null;
					}),
				);
				yield* client.call((c) =>
					c.imports.cancelRun({ params: { runId: ImportRunId.make(nativeCancelledRunId) } }),
				);
				const nativeCancelled = yield* pollImportRunUntilTerminal(client, nativeCancelledRunId);
				expect(nativeCancelled.status).toBe("cancelled");
				const entitySummary = nativeCancelled.summary.find(({ unit }) => unit === "entities");
				expect(entitySummary?.counts.created).toBeGreaterThan(0);
				expect(entitySummary?.counts.created).toBeLessThan(120);
				expect(entitySummary?.counts.unsuccessful).toBe(0);
			}),
		300_000,
	);
});
