import { Layer } from "effect";

import { AuthServiceLive } from "#modules/accounts/auth/layer";
import { ChangeSetsLive } from "#modules/changes/layer";
import { RelationshipSchemaReaderLive } from "#modules/definitions/layer";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { ImportsServiceLive, IngestionExecutionLive } from "#modules/imports/layer";
import { ImportsRepository } from "#modules/imports/repository";
import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { PluginIngestionServiceLive, PluginInstallationRuntimeLive } from "#modules/plugins/layer";
import { PluginRepository } from "#modules/plugins/packages/repository";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { ReminderWorkerLive } from "#modules/reminders/layer";
import { PluginCronServiceLive } from "#modules/scheduler/layer";
import { SandboxWorkflowPinningLive, ScriptExecutionServiceLive } from "#modules/scripts/layer";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { SignalScheduleWorkerLive } from "#modules/signal-schedules/layer";

import { OperationalGateService } from "./operational-gate-service";
import { TestSupportService } from "./service";

export const TestSupportServicesLive = Layer.mergeAll(
	ReminderWorkerLive,
	SignalScheduleWorkerLive,
	TestSupportService.layer.pipe(
		Layer.provide(
			Layer.mergeAll(
				AuthServiceLive,
				EntitiesRepositoryLive,
				PluginCronServiceLive,
				ChangeSetsLive,
				PluginRepository.layer,
				SandboxRepository.layer,
				SandboxWorkflowPinningLive,
				RelationshipsRepository.layer,
				PluginIngestionServiceLive,
				PluginInstallationRuntimeLive,
				RelationshipSchemaReaderLive,
			),
		),
		Layer.provide(DefinitionRepository.layer),
	),
	OperationalGateService.layer.pipe(
		Layer.provide(
			Layer.mergeAll(
				ImportsServiceLive,
				IngestionExecutionLive,
				ImportsRepository.layer,
				ScriptExecutionServiceLive,
				PluginRuntimeResolverLive,
			),
		),
	),
);
