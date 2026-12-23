import { IngestionIssue } from "@ryot-io/contract/modules/imports/ingestion";
import { ImportRunFailureReason } from "@ryot-io/contract/modules/imports/schemas";
import { ImportRunId } from "@ryot-io/contract/schema/brands";
import {
	ascending,
	column,
	defineRecipe,
	eq,
	literal,
	selectedField,
	selectedRows,
	table,
} from "@ryot-io/ryotql";
import {
	importIssuesRecipe,
	importRunRecipe,
	integrationImportRunsRecipe,
	manualImportRunsRecipe,
} from "@ryot-io/ryotql-recipes/import-runs";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect, Result, Schema } from "effect";

import { manifestText } from "~/fixtures/kernel/manifest-text";
import { requirePresent } from "~/support/assertions";

import type { Client } from "./auth";
import { checkpointPauseSource } from "./checkpoint-pause";
import { pollUntil } from "./polling";
import { executeRyotQLRecipe } from "./ryotql";
import { installTestPluginBundle } from "./test-plugin";
import { uploadTemporaryFile } from "./uploads";

export const importIssuesExportSchema = Schema.Struct({
	runId: ImportRunId,
	source: Schema.String,
	issues: Schema.Array(IngestionIssue),
	failureReason: Schema.NullOr(ImportRunFailureReason),
});
const FIXTURE_HANDLE_IMPORT_SOURCE = "e2e_harvest_handle_import_v1";

const FIXTURE_HANDLE_IMPORT_WORKFLOW_SOURCE = `
import {
  genericImportApplyReference,
  genericImportCaptureReference,
  genericImportSealReference,
  genericImportWorkflowInputSchema,
  genericImportWorkflowResultSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { defineWorkflow, Effect } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";

const writeChunk = {
  referenceKind: "operation" as const,
  input: Schema.Struct({}),
   output: Schema.Struct({ chunkHandles: Schema.Array(Schema.String) }),
  operationSlug: "import.e2e-write-harvest-chunk",
};

export default defineWorkflow({
  name: "E2E harvest handle import",
  slug: "workflow.e2e-harvest-handle-import",
  input: genericImportWorkflowInputSchema,
  output: genericImportWorkflowResultSchema,
  run: (input, replay) =>
    Effect.gen(function* () {
       const { chunkHandles: handles } = yield* replay.activity("write-chunk", writeChunk, {});
       const attribution = { runId: input.runId, command: input.command };
       for (const [ordinal, handle] of handles.entries()) {
         const captured = yield* replay.child("capture-" + ordinal, genericImportCaptureReference, {
           ...attribution,
           operation: { action: "capture", phase: "application", ordinal, handle, captureId: "chunk-" + ordinal, checkpoint: {} },
         });
         yield* replay.child("apply-" + ordinal, genericImportApplyReference, {
           ...attribution,
           operation: { action: "apply", ordinal, batchId: "batch-" + ordinal, captureId: captured.captureId, inputFingerprint: captured.inputFingerprint },
         });
       }
       const sealed = yield* replay.child("seal", genericImportSealReference, { ...attribution, operation: { action: "seal" } });
       return { output: { summary: sealed.summary, issues: [] } };
    }),
});
`;

const fixtureHandleImportChunkSource = (failureCount: number) => {
	const failures = Array.from({ length: failureCount }, (_, index) => ({
		itemIndex: index,
		recordKind: "record",
		unit: { key: "test.records" },
		stage: "input_transformation",
		sourceIdentifier: `fixture-${index}`,
		operationId: `fixture-failure-${index}`,
		sourceLabel: `Harvest fixture ${index + 1}`,
	}));
	return `
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { sandboxScratchManifestSchema, writeScratchChunks } from "@ryot-io/plugin-backend-sdk/filesystem";
import { defineOperation } from "@ryot-io/plugin-backend-sdk/operation";

export default defineOperation({
  name: "E2E write harvest chunk",
  slug: "import.e2e-write-harvest-chunk",
  input: Schema.Struct({}),
   output: sandboxScratchManifestSchema,
  run: () =>
     Effect.gen(function* () {
       const failures = ${JSON.stringify(failures)};
       const chunks: { name: string; contents: string }[] = [];
       for (let offset = 0; offset < failures.length; offset += 100) {
         chunks.push({ name: "fixture-" + offset + ".json", contents: JSON.stringify({ failures: failures.slice(offset, offset + 100), items: [] }) });
       }
       return { output: yield* writeScratchChunks(chunks) };
     }),
});
`;
};

export const installTestHarvestHandleImportPlugin = (
	failureCount = 1,
	sourceSlug = FIXTURE_HANDLE_IMPORT_SOURCE,
) =>
	Effect.suspend(() =>
		installTestPluginBundle({
			scope: "system",
			workflows: [{ slug: "import", scriptSlug: "workflow.e2e-harvest-handle-import" }],
			files: {
				"backend/scripts/import.sandbox.ts": FIXTURE_HANDLE_IMPORT_WORKFLOW_SOURCE,
				"backend/scripts/write-chunk.sandbox.ts": fixtureHandleImportChunkSource(failureCount),
			},
			importSources: [
				{
					slug: sourceSlug,
					workflowSlug: "import",
					name: manifestText("E2E harvest handle import"),
					inputSchema: { fields: {}, unknownKeys: "strict" },
					description: manifestText("Import fixture for opaque harvest handles"),
				},
			],
			scripts: [
				{
					kind: "workflow",
					capabilities: [],
					requiredPluginConfigKeys: [],
					name: "E2E harvest handle import",
					entry: "backend/scripts/import.sandbox.ts",
					slug: "workflow.e2e-harvest-handle-import",
				},
				{
					kind: "operation",
					capabilities: ["scratch"],
					requiredPluginConfigKeys: [],
					name: "E2E write harvest chunk",
					slug: "import.e2e-write-harvest-chunk",
					entry: "backend/scripts/write-chunk.sandbox.ts",
				},
			],
		}),
	);

const testImportPinningWorkflowSource = (scriptSlug: string) => `
import {
  genericImportWorkflowInputSchema,
  genericImportWorkflowResultSchema,
} from "@ryot-io/plugin-backend-sdk/imports";
import { Effect, defineOperationReference, defineWorkflow } from "@ryot-io/plugin-backend-sdk/workflow";
import { Schema } from "@ryot-io/plugin-kit/effect";

const pause = defineOperationReference({ input: Schema.Struct({}), output: Schema.Null, operationSlug: ${JSON.stringify(`${scriptSlug}-pause`)} });
export default defineWorkflow({
  name: "E2E import pinning",
  slug: ${JSON.stringify(scriptSlug)},
  input: genericImportWorkflowInputSchema,
  output: genericImportWorkflowResultSchema,
  checkpoint: Schema.Null,
  run: (_input, replay) =>
    Effect.gen(function* () {
      yield* replay.activity("pause", pause, {});
      return yield* replay.save(null);
    }),
});
`;

export const installTestImportPinningPlugin = Effect.flatMap(randomUuid, (suffix) => {
	const source = `e2e_pinned_import_${suffix.replaceAll("-", "_")}`;
	const workflowSlug = `pinning-import-${suffix}`;
	const scriptSlug = `workflow.e2e-pinning-import-${suffix}`;
	const entry = `backend/scripts/${workflowSlug}.sandbox.ts`;

	return installTestPluginBundle({
		scope: "system",
		workflows: [{ scriptSlug, slug: workflowSlug }],
		files: {
			[entry]: testImportPinningWorkflowSource(scriptSlug),
			"backend/scripts/pause.sandbox.ts": checkpointPauseSource(`${scriptSlug}-pause`),
		},
		importSources: [
			{
				slug: source,
				workflowSlug,
				name: manifestText("E2E import pinning"),
				inputSchema: { fields: {}, unknownKeys: "strict" },
				description: manifestText("Hold an accepted import open until it is cancelled"),
			},
		],
		scripts: [
			{
				capabilities: [],
				kind: "operation",
				name: "Checkpoint pause",
				slug: `${scriptSlug}-pause`,
				requiredPluginConfigKeys: [],
				entry: "backend/scripts/pause.sandbox.ts",
			},
			{
				entry,
				slug: scriptSlug,
				kind: "workflow",
				capabilities: [],
				oauthConnectionFields: [],
				name: "E2E import pinning",
				executableDependencies: [],
				requiredPluginConfigKeys: [],
				optionalPluginConfigKeys: [],
			},
		],
	}).pipe(Effect.map((plugin) => ({ plugin, source })));
});

export const uploadImportFile = (
	client: Client,
	content: string,
	fileName: string,
	mimeType: string,
) => uploadTemporaryFile(client, { fileName, body: content, contentType: mimeType });

export const listManualImportRuns = (client: Client, after: string | undefined, limit: number) =>
	executeRyotQLRecipe(
		client,
		manualImportRunsRecipe,
		{},
		{ pages: { importRuns: { after, limit } } },
	);

export const listIntegrationImportRuns = (
	client: Client,
	integrationId: string,
	after: string | undefined,
	limit: number,
) =>
	executeRyotQLRecipe(
		client,
		integrationImportRunsRecipe,
		{ integrationId },
		{ pages: { importRuns: { after, limit } } },
	);

export const getImportRun = (
	client: Client,
	runId: string,
	issueAfter: string | undefined,
	issueLimit: number,
) =>
	Effect.gen(function* () {
		const detail = yield* executeRyotQLRecipe(client, importRunRecipe, { runId });
		const issues = yield* executeRyotQLRecipe(
			client,
			importIssuesRecipe,
			{ runId },
			{ pages: { issues: { after: issueAfter, limit: issueLimit } } },
		);
		return { ...detail, issues };
	});

const importedEntity = table("entity", "importedEntity");
const importedEntityNamesRecipe = (entitySchemaSlug: string) => {
	return defineRecipe({
		map: ({ entities }) => Result.succeed(entities),
		queries: {
			entities: selectedRows(importedEntity, {
				limit: 100,
				orderBy: [ascending(column(importedEntity, "name"))],
				where: eq(column(importedEntity, "entitySchemaSlug"), literal(entitySchemaSlug)),
				selection: { name: selectedField(column(importedEntity, "name"), Schema.String) },
			}),
		},
	});
};

export const listImportedEntityNames = (client: Client, entitySchemaSlug: string) =>
	executeRyotQLRecipe(client, importedEntityNamesRecipe(entitySchemaSlug), {}).pipe(
		Effect.map(({ items }) => items.map(({ name }) => name)),
	);

export const pollImportRunUntilTerminal = (client: Client, runId: string) =>
	pollUntil(
		`Import run '${runId}' to become terminal`,
		Effect.gen(function* () {
			const detail = yield* getImportRun(client, runId, undefined, 100);
			const run = requirePresent(detail.run, `Import run '${runId}' not found`);
			if (run.status === "completed" || run.status === "failed" || run.status === "cancelled") {
				return run;
			}
			return null;
		}),
	);
