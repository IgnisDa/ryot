import { expect } from "bun:test";

import {
	AutomationExecutionId,
	EntityId,
	EntitySchemaSlug,
	ImportRunId,
	PluginId,
	SandboxProviderId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { IsoUtcString } from "@ryot-io/contract/schema/utils";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";
import { WorkflowEngine, WorkflowInstance } from "effect/workflow/WorkflowEngine";

import { rootLifecycleCommand } from "#modules/automations/lifecycle/command";
import {
	type RecordedCommit,
	recordingChangeSets,
} from "#modules/changes/change-sets.test-support";
import { kernelWriter } from "#modules/changes/changes";
import { DomainWriteChecks } from "#modules/entities/write-context";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { ScriptExecutionService } from "#modules/scripts/executions/service";
import { ScriptExecutionWorkflow } from "#modules/scripts/executions/workflow";
import { DatabaseSession } from "#platform/db/session";
import { makeWorkflowActivityEngine } from "#testing/effect";

import { ProviderAssetRepository } from "./asset-repository";
import {
	EntityImportWorkflowOperations,
	EntityImportWorkflowOperationsLive,
} from "./operations-workflow";

const now = IsoUtcString.make("2026-09-16T00:00:00.000Z");
const userId = UserId.make("user-1");
const providerId = SandboxProviderId.make("provider-1");
const entitySchemaSlug = EntitySchemaSlug.make("record");
const entity = {
	providerId,
	name: "Record",
	properties: {},
	createdAt: now,
	updatedAt: now,
	populatedAt: now,
	entitySchemaSlug,
	externalId: "external-1",
	id: EntityId.make("entity-1"),
	entitySchemaPluginId: PluginId.make("plugin-1"),
};

const commits: RecordedCommit[] = [];
const operationsLayer = EntityImportWorkflowOperationsLive.pipe(
	Layer.provide(
		Layer.mergeAll(
			Layer.mock(ProviderAssetRepository)({}),
			Layer.mock(DatabaseSession)({}),
			Layer.mock(ScriptExecutionService)({}),
			Layer.mock(PluginRuntimeResolver)({}),
			Layer.mock(DomainWriteChecks)({}),
			recordingChangeSets((commit) => Effect.sync(() => void commits.push(commit))),
		),
	),
);

layer(operationsLayer)((test) => {
	test.effect(
		"commits the provider completion as an owner-scoped kernel trigger",
		() => {
			const command = {
				...rootLifecycleCommand({
					occurredAt: now,
					source: "import",
					lane: "background",
					accountUserId: userId,
					itemIdentity: "import-item",
					initiator: { id: userId, kind: "user" },
					importRunId: ImportRunId.make("import-1"),
					executionId: AutomationExecutionId.make("import-command"),
				}),
				writeContext: null,
			};
			const instance = WorkflowInstance.initial(
				ScriptExecutionWorkflow,
				"provider-completion-test",
			);

			return Effect.gen(function* () {
				const operations = yield* EntityImportWorkflowOperations;
				yield* operations.completeProviderEntityImport(
					{
						command,
						providerId,
						entitySchemaSlug,
						externalId: entity.externalId,
						executionId: "provider-completion",
						pluginId: entity.entitySchemaPluginId,
						entityScope: { userId, type: "global" },
					},
					entity,
				);

				expect(commits).toEqual([
					{
						command,
						options: {
							writer: kernelWriter(null, { kind: "plugin", pluginId: entity.entitySchemaPluginId }),
						},
						changes: {
							triggers: [
								{
									scopeUserId: userId,
									change: {
										providerId,
										entitySchemaSlug,
										category: "change",
										entityId: entity.id,
										operation: "complete",
										externalId: entity.externalId,
										resource: "provider-entity-import",
										entitySchemaPluginId: entity.entitySchemaPluginId,
									},
								},
							],
						},
					},
				]);
			}).pipe(
				Effect.provideService(WorkflowInstance, instance),
				Effect.provideService(WorkflowEngine, makeWorkflowActivityEngine(instance)),
			);
		},
		testTimeout,
	);
});
