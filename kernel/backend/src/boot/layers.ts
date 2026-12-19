import { BunCrypto, BunServices } from "@effect/platform-bun";
import { ExecutionFileStore } from "@ryot-io/sandbox/host/execution-files";
import { Effect, Layer } from "effect";

import { WorkflowEngineLive } from "#boot/workflow-engine";
import { AuthServiceLive } from "#modules/accounts/auth/layer";
import { LifecycleWriteGuard } from "#modules/accounts/auth/lifecycle-write-guard";
import {
	UserLifecycleJobProvidedLive,
	UserLifecycleServiceLive,
} from "#modules/accounts/lifecycle/layer";
import { UserSettingsServiceLive } from "#modules/accounts/preferences/layer";
import {
	UserBootstrapJobProvidedLive,
	UserBootstrapSchedulingLive,
} from "#modules/accounts/provisioning/layer";
import { ReleaseNotesServiceLive } from "#modules/accounts/release-notes/layer";
import { usageCatalog } from "#modules/accounts/usage/metrics";
import { UsageCatalog, UsageService } from "#modules/accounts/usage/service";
import { AgentCapabilityCallsProvidedLive } from "#modules/agent-tools/layer";
import { ApplicationsRepository } from "#modules/applications/repository";
import { ApplicationsService } from "#modules/applications/service";
import {
	ManagedAssetCollectorLive,
	ObjectStorageServiceLive,
	UploadServicesLive,
} from "#modules/assets/layer";
import { ManagedAssetsRepository } from "#modules/assets/storage/managed-assets-repository";
import {
	AssistantRecoveryLive,
	AssistantServiceLive,
	AssistantWorkflowDefinitionsLive,
	AssistantWriteApprovalsLive,
} from "#modules/assistant/layer";
import { AssistantProviderConfiguration } from "#modules/assistant/provider-configuration";
import {
	AutomationRetentionLive,
	AutomationRunOperationsServiceLive,
	LifecycleServicesLive,
	NotificationSubscriptionsServiceLive,
} from "#modules/automations/layer";
import { ScriptRunJobLive } from "#modules/automations/run-job-live";
import { BackupJobsLive, BackupServicesLive } from "#modules/backups/layer";
import { CalendarSourcesServiceLive } from "#modules/calendar-sources/layer";
import {
	ChangeSetsLive,
	PluginBootstrapEntitiesRuntimeLive,
	ScriptChangesLive,
} from "#modules/changes/layer";
import { CollectionsServiceLive } from "#modules/collections/layer";
import { ContentReportsServiceLive } from "#modules/content-reports/layer";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldJobsLive } from "#modules/derived-values/jobs";
import { FoldMarks } from "#modules/derived-values/marks";
import { Folds } from "#modules/derived-values/service";
import { EntityEditorServiceLive } from "#modules/entities/editor/layer";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import {
	DeclaredLifecycleWorkProvidedLive,
	EntityGraphCollectorLive,
} from "#modules/entities/layer";
import { TranslationsServiceLive } from "#modules/entities/localization/layer";
import { EntityTranslationJobLive } from "#modules/entities/localization/translation-job";
import { ProviderAssetAdmission } from "#modules/entities/providers/asset-sync";
import { EntityImportJobLive } from "#modules/entities/providers/entity-import-job";
import {
	EntityEnrichmentServiceLive,
	EntityImportServiceLive,
	EntityImportWorkflowOperationsProvidedLive,
	EntityPopulationJobProvidedLive,
	EntityPopulationLive,
	PopulationRequestJobProvidedLive,
	ProviderAssetJobProvidedLive,
	ProviderEntitySearchServiceLive,
} from "#modules/entities/providers/layer";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { EventMutationsLive } from "#modules/events/layer";
import { WorkflowGarbageCollector } from "#modules/garbage-collection/workflows";
import { ImportRunCancellationService } from "#modules/imports/cancellation-service";
import { IngestionCaptures } from "#modules/imports/capture-service";
import { GenericImportChunks } from "#modules/imports/generic-import-workflow";
import { ImportWorkflowDefinitionsLive } from "#modules/imports/import-run-workflow-live";
import {
	GenericImportChunksProvidedLive,
	ImportsServiceLive,
	IngestionArtifactStagingProvidedLive,
	IngestionRetirementLive,
	IntegrationEventFlushJobProvidedLive,
} from "#modules/imports/layer";
import { ImportsRepository } from "#modules/imports/repository";
import { UpgradeReportService } from "#modules/imports/upgrade-report";
import { InstanceAdminServiceLive } from "#modules/instance-admin/layer";
import { IntegrationWorkflowDefinitionsLive } from "#modules/integrations/integration-workflow-live";
import {
	IntegrationsServiceLive,
	IntegrationSyncJobProvidedLive,
} from "#modules/integrations/layer";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { LiveUpdates } from "#modules/live-updates/hub";
import { McpServiceLive } from "#modules/mcp/layer";
import { AccountAdmission } from "#modules/mutations/account-admission";
import { IdempotencyKeys } from "#modules/mutations/idempotency";
import {
	NotificationAdmissionsLive,
	NotificationDeliveryJobProvidedLive,
	NotificationDeliveryServiceLive,
	NotificationsServiceLive,
} from "#modules/notifications/layer";
import { OAuthConnectionsServiceLive } from "#modules/oauth-connections/layer";
import {
	ClientArtifactGrantServiceLive,
	ClientArtifactStoreLive,
} from "#modules/pages/bundles/layer";
import { PagesServiceLive } from "#modules/pages/preparation/layer";
import {
	PluginRevisionRebuildDispatcherLive,
	PluginRevisionRebuildJobLive,
} from "#modules/plugins/builds/rebuild-job";
import { PluginCatalogInvalidatorLive } from "#modules/plugins/catalog/events";
import {
	PluginMessageCatalogs,
	PluginMessageRegistryLive,
} from "#modules/plugins/catalog/messages";
import { PluginRevisionClients } from "#modules/plugins/catalog/revision-client";
import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { SourceCatalog } from "#modules/plugins/catalog/sources";
import { PluginConfigEncryptionKey } from "#modules/plugins/configuration/encryption-key";
import { PluginDraftBuildJobLive } from "#modules/plugins/drafts/build-job";
import { PluginInstallationJobLive } from "#modules/plugins/installations/job";
import { PluginInstallationSweepDispatcherLive } from "#modules/plugins/installations/sweep";
import {
	PluginCatalogHubLive,
	PluginDraftServiceLive,
	PluginIngestionServiceLive,
	PluginInstallationMigrationLive,
	PluginInstallationRuntimeLive,
	PluginInvalidationSubscriberLive,
	PluginPublishersLive,
	PluginSourcesLive,
} from "#modules/plugins/layer";
import {
	OperationsServiceLive,
	PluginInstallationJobOperationsProvidedLive,
} from "#modules/plugins/operations/layer";
import { PluginRepository } from "#modules/plugins/packages/repository";
import { SystemPlugins } from "#modules/plugins/packages/system";
import { ComputedQueriesLive } from "#modules/plugins/queries/computed";
import { PublishingLive, SectionRefreshJobLive } from "#modules/publishing/layer";
import { RelationshipsServiceLive } from "#modules/relationships/layer";
import { ReminderEntityLifecycleLive } from "#modules/reminders/entity-lifecycle";
import { RemindersServiceLive, ReminderWorkerLive } from "#modules/reminders/layer";
import { RyotQLService } from "#modules/ryotql/service";
import { FrequentCronSchedulerLive } from "#modules/scheduler/frequent-cron";
import { PluginCronSchedulerProvidedLive, PluginCronServiceLive } from "#modules/scheduler/layer";
import { SandboxExecutionAuthorityLive } from "#modules/scripts/authorization/authority";
import { ScriptCalls } from "#modules/scripts/executions/calls";
import { SandboxWorkflowDefinitionsLive } from "#modules/scripts/executions/workflow-live";
import { ScriptRunRepository } from "#modules/scripts/history/repository";
import { SandboxHostConfigLive } from "#modules/scripts/host/sandbox-host-live";
import { SandboxWorkflowPinningLive, ScriptExecutionServiceLive } from "#modules/scripts/layer";
import { ExecutableArtifacts } from "#modules/scripts/registry/executable-artifacts";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";
import { SignalScheduleWorkerLive } from "#modules/signal-schedules/layer";
import { TestSupportServicesLive } from "#modules/test-support/layer";
import { Broadcast } from "#platform/broadcast";
import { AppConfig } from "#platform/config/service";
import { MigrationsComplete } from "#platform/db/migrate";
import { PgClientLive } from "#platform/db/postgres";
import { DatabaseSession } from "#platform/db/session";
import { EntitlementService } from "#platform/entitlements";
import { EgressHttpClientLive } from "#platform/http/egress-client";
import { JobQueue } from "#platform/jobs/queue";
import { JobHandlers, JobWorkerLive } from "#platform/jobs/worker";
import { ObservabilityLive } from "#platform/observability/observability";
import { ServerRun } from "#platform/server-run";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { LocalStorageService } from "#platform/storage/local-storage";
import { S3Service } from "#platform/storage/s3";
import { SignedTickets } from "#platform/storage/signed-tickets";
import { TransientValues } from "#platform/transient-values";

import { AdmittedWorkflowCatalogueLive } from "./admitted-workflows";
import { FrequentCronJobLive } from "./frequent-cron-job";
import { ImportRunExecutionControllerLive } from "./import-run-execution-controller";
import { KernelWorkflowReferencesLive } from "./kernel-workflow-references";
import {
	RuntimeSandboxExecutorLive,
	SandboxDurableHostDispatcherProvidedLive,
} from "./script-host";
import { ServerLive } from "./server";

const ConfigLive = Layer.mergeAll(AppConfig.layer, BunServices.layer, BunCrypto.layerSecureRandom);

const SignedUrlInfrastructureLive = Layer.provideMerge(
	Layer.mergeAll(LocalStorageService.layer, SignedTickets.layer),
	HmacSigner.layer,
);

const BaseInfrastructureServicesLive = Layer.provideMerge(
	Layer.merge(ExecutionFileStore.layer, PluginMessageRegistryLive),
	Layer.provideMerge(
		SandboxHostConfigLive,
		Layer.provideMerge(
			TransientValues.layer,
			Layer.mergeAll(
				PgClientLive,
				DatabaseSession.layer,
				Broadcast.layer,
				SignedUrlInfrastructureLive,
				ServerRun.layer,
				S3Service.layer,
				EntitlementService.layer,
				EgressHttpClientLive,
			),
		),
	),
);

const CoreInfrastructureDependenciesLive = BaseInfrastructureServicesLive.pipe(
	Layer.provideMerge(ConfigLive),
);

const ApplicationInfrastructureLive = Layer.merge(
	WorkflowEngineLive,
	GenericImportChunks.layer,
).pipe(
	Layer.provideMerge(Layer.merge(JobQueue.layer, JobHandlers.layer)),
	Layer.provideMerge(CoreInfrastructureDependenciesLive),
);

// Content lifecycle services cross the plugin/definition boundary during writes.
const ContentLifecycleRepositoriesLive = Layer.merge(
	PluginRepository.layer,
	DefinitionRepository.layer,
);

// One reference keeps a single sandbox runtime with ingestion staging for every consumer.
const StagedRuntimeSandboxExecutorLive = RuntimeSandboxExecutorLive.pipe(
	Layer.provide(IngestionArtifactStagingProvidedLive),
);

const SandboxWorkflowDependenciesLive = Layer.mergeAll(
	SandboxRepository.layer,
	SandboxWorkflowPinningLive,
	SandboxWorkflowReferenceRepository.layer,
	KernelWorkflowReferencesLive.pipe(
		Layer.provide(
			Layer.mergeAll(
				EnrichmentRequests.layer,
				EntitiesRepositoryLive,
				ImportsRepository.layer,
				IngestionCaptures.layer,
				IntegrationsRepository.layer,
				PluginRuntimeResolverLive,
				SandboxRepository.layer,
				SandboxExecutionAuthorityLive.pipe(Layer.provide(SandboxRepository.layer)),
			),
		),
	),
);

const AutomationRunOperationsLive = Layer.provide(
	AutomationRunOperationsServiceLive,
	ScriptChangesLive,
);

const ServicesLive = Layer.mergeAll(
	AssistantProviderConfiguration.layer,
	AssistantServiceLive,
	AuthServiceLive,
	BackupServicesLive,
	ChangeSetsLive,
	CollectionsServiceLive,
	EntityEditorServiceLive,
	EntityImportServiceLive,
	EntityEnrichmentServiceLive,
	EntityPopulationLive,
	InstanceAdminServiceLive,
	ImportsServiceLive,
	ImportRunCancellationService.layer.pipe(
		Layer.provide(Layer.merge(ImportsRepository.layer, ImportRunExecutionControllerLive)),
	),
	IntegrationsServiceLive,
	LiveUpdates.layer,
	NotificationDeliveryServiceLive,
	NotificationAdmissionsLive,
	NotificationsServiceLive,
	OAuthConnectionsServiceLive,
	McpServiceLive,
	RemindersServiceLive,
	ContentReportsServiceLive,
	ReminderWorkerLive,
	OperationsServiceLive,
	PluginIngestionServiceLive,
	PluginCatalogInvalidatorLive,
	PluginInvalidationSubscriberLive,
	PluginInstallationRuntimeLive,
	PluginPublishersLive,
	PluginSourcesLive,
	PluginDraftServiceLive,
	ProviderEntitySearchServiceLive,
	RelationshipsServiceLive,
	ScriptExecutionServiceLive,
	CalendarSourcesServiceLive,
	SignalScheduleWorkerLive,
	RyotQLService.layer,
	NotificationSubscriptionsServiceLive,
	TranslationsServiceLive,
	UploadServicesLive,
	ManagedAssetCollectorLive,
	EntityGraphCollectorLive,
	UserLifecycleServiceLive,
	UserSettingsServiceLive,
	ReleaseNotesServiceLive,
	UsageService.layer.pipe(
		Layer.provide(
			Layer.effect(
				UsageCatalog,
				Effect.map(SystemPlugins, (plugins) =>
					usageCatalog(plugins.sources.map((source) => source.manifest)),
				),
			).pipe(Layer.provide(SystemPlugins.layer)),
		),
	),
	UserBootstrapSchedulingLive,
	PagesServiceLive,
	ClientArtifactGrantServiceLive,
	ClientArtifactStoreLive,
	AutomationRetentionLive,
	WorkflowGarbageCollector.layer,
	PluginCronServiceLive,
	LifecycleServicesLive,
	// HTTP routes consume these ports directly.
	LifecycleWriteGuard.layer,
	ObjectStorageServiceLive,
	PluginCatalogHubLive,
	PluginMessageCatalogs.layer,
	PluginRevisionClients.layer,
).pipe(
	Layer.provideMerge(StagedRuntimeSandboxExecutorLive),
	Layer.provideMerge(PluginConfigEncryptionKey.layer),
	Layer.provide(Layer.merge(ContentLifecycleRepositoriesLive, AdmittedWorkflowCatalogueLive)),
	Layer.provideMerge(DeclaredLifecycleWorkProvidedLive),
);

const ServicesWithTestSupportLive = Layer.merge(PublishingLive, UpgradeReportService.layer).pipe(
	Layer.provideMerge(ApplicationsService.layer),
	Layer.provide(
		Layer.mergeAll(ApplicationsRepository.layer, AccountAdmission.layer, IdempotencyKeys.layer),
	),
	Layer.provideMerge(
		Layer.merge(
			ServicesLive,
			TestSupportServicesLive.pipe(Layer.provide(StagedRuntimeSandboxExecutorLive)),
		),
	),
	Layer.provide(PluginBootstrapEntitiesRuntimeLive),
	Layer.provideMerge(Layer.mergeAll(IngestionRetirementLive, PluginRuntimeResolverLive)),
	Layer.provide(AdmittedWorkflowCatalogueLive),
	Layer.provideMerge(
		ComputedQueriesLive.pipe(
			Layer.provide(Layer.merge(SandboxRepository.layer, PluginRuntimeResolverLive)),
		),
	),
	Layer.provideMerge(
		ScriptCalls.layer.pipe(
			Layer.provide(Layer.merge(ExecutableArtifacts.layer, StagedRuntimeSandboxExecutorLive)),
		),
	),
);

// Boot merges feature-owned definitions and keeps cross-feature composition explicit here.
const RuntimeWorkflowDefinitionsLive = Layer.mergeAll(
	AssistantWorkflowDefinitionsLive,
	ImportWorkflowDefinitionsLive,
	GenericImportChunksProvidedLive,
	Layer.provide(
		IntegrationWorkflowDefinitionsLive,
		Layer.mergeAll(SourceCatalog.layer, ImportsRepository.layer, IntegrationsRepository.layer),
	),
	Layer.provide(
		SandboxWorkflowDefinitionsLive,
		Layer.mergeAll(
			SandboxWorkflowDependenciesLive,
			ScriptChangesLive,
			ExecutableArtifacts.layer,
			ScriptRunRepository.layer,
		),
	),
).pipe(Layer.provide(AdmittedWorkflowCatalogueLive));

const RuntimeSchedulersLive = Layer.mergeAll(
	FrequentCronSchedulerLive,
	PluginInstallationSweepDispatcherLive,
	PluginRevisionRebuildDispatcherLive,
	PluginCronSchedulerProvidedLive,
);

// Handlers register before the worker starts claiming.
const RuntimeJobsLive = JobWorkerLive.pipe(
	Layer.provide(
		Layer.mergeAll(
			FrequentCronJobLive.pipe(
				Layer.provide(
					Layer.mergeAll(EnrichmentRequests.layer, FoldMarks.layer, ProviderAssetAdmission.layer),
				),
			),
			NotificationDeliveryJobProvidedLive,
			UserLifecycleJobProvidedLive.pipe(Layer.provide(PluginBootstrapEntitiesRuntimeLive)),
			BackupJobsLive,
			IntegrationSyncJobProvidedLive,
			IntegrationEventFlushJobProvidedLive,
			UserBootstrapJobProvidedLive.pipe(Layer.provide(PluginBootstrapEntitiesRuntimeLive)),
			PluginInstallationJobLive,
			PluginRevisionRebuildJobLive,
			PluginDraftBuildJobLive,
			SectionRefreshJobLive,
			FoldJobsLive.pipe(Layer.provide(Layer.merge(EventMutationsLive, Folds.layer))),
			ScriptRunJobLive,
			EntityPopulationJobProvidedLive,
			PopulationRequestJobProvidedLive,
			ProviderAssetJobProvidedLive,
			EntityImportJobLive.pipe(
				Layer.provide(
					Layer.mergeAll(
						EnrichmentRequests.layer,
						EntitiesRepositoryLive,
						ScriptExecutionServiceLive,
					),
				),
			),
			EntityTranslationJobLive.pipe(
				Layer.provide(
					Layer.mergeAll(
						EnrichmentRequests.layer,
						TranslationsServiceLive,
						ScriptExecutionServiceLive,
					),
				),
			),
		),
	),
);

// Workflows register before the worker claims their activations.
const RuntimeWorkLive = RuntimeJobsLive.pipe(Layer.provideMerge(RuntimeWorkflowDefinitionsLive));

const RuntimeLive = Layer.mergeAll(
	RuntimeWorkLive,
	ServerLive.pipe(
		Layer.provide(AssistantRecoveryLive),
		Layer.provide(RuntimeWorkflowDefinitionsLive),
	),
	RuntimeSchedulersLive,
);

const MigrationBootstrapServicesLive = NotificationSubscriptionsServiceLive.pipe(
	Layer.provide(ContentLifecycleRepositoriesLive),
);

export const SchemaMigrationLive = MigrationsComplete.layer;

export const MigrationDatabaseLive = Layer.merge(PgClientLive, DatabaseSession.layer).pipe(
	Layer.provideMerge(ConfigLive),
);

export const MigrationInfrastructureLive = Layer.mergeAll(
	MigrationBootstrapServicesLive,
	PluginInstallationMigrationLive,
	IntegrationsRepository.layer,
).pipe(
	Layer.provideMerge(DeclaredLifecycleWorkProvidedLive),
	Layer.provideMerge(ReminderEntityLifecycleLive),
	Layer.provideMerge(AdmittedWorkflowCatalogueLive),
	Layer.provideMerge(WorkflowEngineLive),
	Layer.provideMerge(Layer.merge(JobQueue.layer, JobHandlers.layer)),
	Layer.provideMerge(PgClientLive),
	// Legacy migration and system ingestion consume these repositories directly.
	Layer.provideMerge(
		Layer.mergeAll(ContentLifecycleRepositoriesLive, ManagedAssetsRepository.layer),
	),
	Layer.provideMerge(TransientValues.layer),
	Layer.provideMerge(Broadcast.layer),
	Layer.provideMerge(SignedUrlInfrastructureLive),
	Layer.provideMerge(S3Service.layer),
	Layer.provideMerge(PluginConfigEncryptionKey.layer),
	Layer.provideMerge(EntitlementService.layer),
	Layer.provideMerge(DatabaseSession.layer),
	Layer.provideMerge(ConfigLive),
);

// Workflow operations cross feature boundaries; boot composes their owning Layers.
const RuntimeWorkflowOperationsLive = Layer.mergeAll(
	SandboxDurableHostDispatcherProvidedLive.pipe(
		Layer.provide(
			AgentCapabilityCallsProvidedLive.pipe(Layer.provide(AssistantWriteApprovalsLive)),
		),
	),
	AutomationRunOperationsLive,
	EntityImportWorkflowOperationsProvidedLive,
	PluginInstallationJobOperationsProvidedLive,
).pipe(Layer.provide(PluginBootstrapEntitiesRuntimeLive));

const RuntimeDependenciesLive = Layer.provideMerge(
	Layer.provideMerge(
		Layer.provideMerge(RuntimeWorkflowOperationsLive, ServicesWithTestSupportLive),
		ReminderEntityLifecycleLive,
	),
	ApplicationInfrastructureLive,
);

export const RuntimeServerLive = RuntimeLive.pipe(Layer.provide(RuntimeDependenciesLive));

export const ObservabilityProvidedLive = ObservabilityLive.pipe(Layer.provide(ConfigLive));
