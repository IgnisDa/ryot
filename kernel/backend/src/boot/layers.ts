import { BunCrypto, BunServices } from "@effect/platform-bun";
import { kernelDefinitionSource } from "@ryot-io/definitions/kernel-definitions";
import { ExecutionFileStore } from "@ryot-io/sandbox/host/execution-files";
import { Effect, Layer } from "effect";

import { WorkflowEngineLive } from "#boot/workflow-engine";
import { AuthServiceLive } from "#modules/accounts/auth/layer";
import { LifecycleWriteGuard } from "#modules/accounts/auth/lifecycle-write-guard";
import {
	UserLifecycleJobProvidedLive,
	UserLifecycleServiceLive,
} from "#modules/accounts/lifecycle/layer";
import {
	UserBootstrapJobProvidedLive,
	UserBootstrapLive,
} from "#modules/accounts/provisioning/layer";
import { usageCatalog } from "#modules/accounts/usage/metrics";
import { UsageCatalog, UsageService } from "#modules/accounts/usage/service";
import { AgentCapabilityCallsProvidedLive } from "#modules/agent-tools/layer";
import { ApplicationsRepository } from "#modules/applications/repository";
import { ApplicationsService } from "#modules/applications/service";
import { ObjectStorageServiceLive, UploadServicesLive } from "#modules/assets/layer";
import { ManagedAssetsRepository } from "#modules/assets/storage/managed-assets-repository";
import {
	AssistantRecoveryLive,
	AssistantServiceLive,
	AssistantWorkflowDefinitionsLive,
	AssistantWriteApprovalsLive,
} from "#modules/assistant/layer";
import { AssistantProviderConfiguration } from "#modules/assistant/provider-configuration";
import { LifecycleServicesLive } from "#modules/automations/layer";
import { ScriptRunJobLive } from "#modules/automations/run-job-live";
import { BackupJobsLive, BackupServicesLive } from "#modules/backups/layer";
import {
	ChangeSetsLive,
	PluginBootstrapEntitiesRuntimeLive,
	ScriptChangesLive,
} from "#modules/changes/layer";
import { CollectionsServiceLive } from "#modules/collections/layer";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldJobsLive } from "#modules/derived-values/jobs";
import { FoldMarks } from "#modules/derived-values/marks";
import { Folds } from "#modules/derived-values/service";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { DeclaredLifecycleWorkProvidedLive } from "#modules/entities/layer";
import { TranslationsServiceLive } from "#modules/entities/localization/layer";
import { EntityTranslationJobLive } from "#modules/entities/localization/translation-job";
import { EntityImportJobLive } from "#modules/entities/providers/entity-import-job";
import {
	EntityImportWorkflowOperationsProvidedLive,
	EntityPopulationJobProvidedLive,
	PopulationRequestJobProvidedLive,
	ProviderAssetsJobProvidedLive,
} from "#modules/entities/providers/layer";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { EventMutationsLive } from "#modules/events/layer";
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
import { InstanceAdminServiceLive } from "#modules/instance-admin/layer";
import { IntegrationWorkflowDefinitionsLive } from "#modules/integrations/integration-workflow-live";
import {
	IntegrationsServiceLive,
	IntegrationSyncJobProvidedLive,
} from "#modules/integrations/layer";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { LiveUpdates } from "#modules/live-updates/hub";
import { McpServiceLive } from "#modules/mcp/layer";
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
import { PluginMessageRegistryLive } from "#modules/plugins/catalog/messages";
import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { SourceCatalog } from "#modules/plugins/catalog/sources";
import { PluginCatalogVersions } from "#modules/plugins/catalog/version";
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
import { ScriptGarbageCollectorLive } from "#modules/plugins/packages/script-garbage-collector";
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
import { UsageObserver } from "#platform/usage";

import { AdmittedWorkflowCatalogueLive } from "./admitted-workflows";
import { FrequentCronJobLive } from "./frequent-cron-job";
import { KernelWorkflowReferencesLive } from "./kernel-workflow-references";
import {
	RuntimeSandboxExecutorLive,
	SandboxDurableHostDispatcherProvidedLive,
} from "./script-host";
import { serverLayer } from "./server";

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

const UsageCatalogLive = Layer.effect(
	UsageCatalog,
	Effect.map(SystemPlugins, ({ sources }) =>
		usageCatalog(
			kernelDefinitionSource().entitySchemas,
			sources.map(({ manifest }) => ({ ...manifest, packageId: manifest.metadata.packageId })),
		),
	),
).pipe(Layer.provide(SystemPlugins.layer));

// Feature Layers read the observer while they are built, so it sits below all of them.
const UsageLive = Layer.effect(
	UsageObserver,
	Effect.map(UsageService, ({ observer }) => observer),
).pipe(Layer.provideMerge(UsageService.layer), Layer.provide(UsageCatalogLive));

const ApplicationInfrastructureLive = Layer.merge(
	WorkflowEngineLive,
	GenericImportChunks.layer,
).pipe(
	Layer.provideMerge(Layer.mergeAll(JobQueue.layer, JobHandlers.layer, UsageLive)),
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

const ServicesLive = Layer.mergeAll(
	AssistantProviderConfiguration.layer,
	AssistantServiceLive,
	AuthServiceLive,
	BackupServicesLive,
	ChangeSetsLive,
	CollectionsServiceLive,
	InstanceAdminServiceLive,
	ImportsServiceLive,
	IntegrationsServiceLive,
	LiveUpdates.layer,
	NotificationDeliveryServiceLive,
	NotificationAdmissionsLive,
	NotificationsServiceLive,
	OAuthConnectionsServiceLive,
	McpServiceLive,
	RemindersServiceLive,
	ReminderWorkerLive,
	OperationsServiceLive,
	PluginIngestionServiceLive,
	PluginCatalogInvalidatorLive,
	PluginInvalidationSubscriberLive,
	PluginInstallationRuntimeLive,
	PluginPublishersLive,
	PluginSourcesLive,
	PluginDraftServiceLive,
	RelationshipsServiceLive,
	ScriptExecutionServiceLive,
	SignalScheduleWorkerLive,
	RyotQLService.layer,
	TranslationsServiceLive,
	UploadServicesLive,
	UserLifecycleServiceLive,
	UserBootstrapLive,
	PagesServiceLive,
	ClientArtifactGrantServiceLive,
	ClientArtifactStoreLive,
	PluginCronServiceLive,
	LifecycleServicesLive,
	// HTTP routes consume these ports directly.
	LifecycleWriteGuard.layer,
	ObjectStorageServiceLive,
	PluginCatalogHubLive,
	PluginCatalogVersions.layer,
	DefinitionCatalog.layer,
).pipe(
	Layer.provideMerge(StagedRuntimeSandboxExecutorLive),
	Layer.provideMerge(PluginConfigEncryptionKey.layer),
	Layer.provide(Layer.merge(ContentLifecycleRepositoriesLive, AdmittedWorkflowCatalogueLive)),
	Layer.provideMerge(DeclaredLifecycleWorkProvidedLive),
);

const ServicesProvidedLive = PublishingLive.pipe(
	Layer.provideMerge(ApplicationsService.layer),
	Layer.provide(ApplicationsRepository.layer),
	Layer.provideMerge(ServicesLive),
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
					Layer.mergeAll(
						EnrichmentRequests.layer,
						FoldMarks.layer,
						ManagedAssetsRepository.layer,
						ScriptRunRepository.layer,
						ScriptGarbageCollectorLive,
					),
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
			ScriptRunJobLive.pipe(Layer.provide(ScriptChangesLive)),
			EntityPopulationJobProvidedLive,
			PopulationRequestJobProvidedLive,
			ProviderAssetsJobProvidedLive,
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

export const SchemaMigrationLive = MigrationsComplete.layer;

export const MigrationDatabaseLive = Layer.merge(PgClientLive, DatabaseSession.layer).pipe(
	Layer.provideMerge(ConfigLive),
);

export const MigrationInfrastructureLive = Layer.mergeAll(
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
	EntityImportWorkflowOperationsProvidedLive,
	PluginInstallationJobOperationsProvidedLive,
).pipe(Layer.provide(PluginBootstrapEntitiesRuntimeLive));

const RuntimeDependenciesLive = Layer.provideMerge(
	Layer.provideMerge(
		Layer.provideMerge(RuntimeWorkflowOperationsLive, ServicesProvidedLive),
		ReminderEntityLifecycleLive,
	),
	ApplicationInfrastructureLive,
);

export const runtimeServerLayer = <E, R>(server: Layer.Layer<never, E, R>) =>
	Layer.mergeAll(
		RuntimeWorkLive,
		server.pipe(
			Layer.provide(AssistantRecoveryLive),
			Layer.provide(RuntimeWorkflowDefinitionsLive),
		),
		RuntimeSchedulersLive,
	).pipe(Layer.provide(RuntimeDependenciesLive));

export const RuntimeServerLive = runtimeServerLayer(serverLayer(Layer.empty));

export const ObservabilityProvidedLive = ObservabilityLive.pipe(Layer.provide(ConfigLive));
