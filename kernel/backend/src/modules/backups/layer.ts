import { Layer } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { ObjectStorageServiceLive, UploadServicesLive } from "#modules/assets/layer";
import { AssistantProviderRepository } from "#modules/assistant/provider-repository";
import { AssistantRepository } from "#modules/assistant/repository";
import { AutomationsRepository } from "#modules/automations/repository";
import { CalendarSourcesRepository } from "#modules/calendar-sources/repository";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { TranslationsRepository } from "#modules/entities/localization/repository";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { EventsRepository } from "#modules/events/repository";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { PageAuthoringRepository } from "#modules/pages/authoring/repository";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
import { PluginCatalogInvalidatorLive } from "#modules/plugins/catalog/events";
import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { PluginInstallationRepository } from "#modules/plugins/installations/repository";
import { PluginBackupRestoreLive } from "#modules/plugins/layer";
import { PluginRepository } from "#modules/plugins/packages/repository";
import { PublicationsRepository } from "#modules/publications/repository";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { RemindersRepository } from "#modules/reminders/repository";
import { SavedViewsRepository } from "#modules/saved-views/repository";

import { ExportBackupJobLive, ExportBackupOperationsLive } from "./export/job";
import { BackupExportSnapshot } from "./export/snapshot";
import { BackupAccountCleanliness } from "./restore/account-cleanliness";
import { RestoreBackupJobLive, RestoreBackupOperationsLive } from "./restore/job";
import { BackupRestoreWriter } from "./restore/writer";
import { BackupsRepository } from "./runs/repository";
import { BackupsService } from "./service";
import { BackupStaging } from "./staging";

export const BackupExportSnapshotLive = BackupExportSnapshot.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			AuthRepository.layer,
			EventsRepository.layer,
			PluginRepository.layer,
			EntitiesRepositoryLive,
			UploadServicesLive,
			DefinitionRepository.layer,
			SavedViewsRepository.layer,
			AutomationsRepository.layer,
			IntegrationsRepository.layer,
			RelationshipsRepository.layer,
			PluginInstallationRepository.layer,
			PluginRuntimeResolverLive,
		),
	),
);

export const BackupAccountCleanlinessLive = BackupAccountCleanliness.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			AuthRepository.layer,
			DefinitionRepository.layer,
			SavedViewsRepository.layer,
			AutomationsRepository.layer,
			PluginInstallationRepository.layer,
		),
	),
);

export const BackupRestoreWriterLive = BackupRestoreWriter.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			FoldMarks.layer,
			AuthRepository.layer,
			BackupStaging.layer,
			EventsRepository.layer,
			PluginRepository.layer,
			EntitiesRepositoryLive,
			RemindersRepository.layer,
			AssistantRepository.layer,
			SavedViewsRepository.layer,
			AutomationsRepository.layer,
			IntegrationsRepository.layer,
			PublicationsRepository.layer,
			TranslationsRepository.layer,
			RelationshipsRepository.layer,
			PageAuthoringRepository.layer,
			ClientArtifactsRepository.layer,
			CalendarSourcesRepository.layer,
			AssistantProviderRepository.layer,
			PluginInstallationRepository.layer,
		),
	),
);

export const BackupServicesLive = Layer.mergeAll(
	BackupRestoreWriterLive,
	PluginBackupRestoreLive,
	BackupExportSnapshotLive,
	BackupAccountCleanlinessLive,
	BackupsService.layer.pipe(
		Layer.provide(
			Layer.mergeAll(
				BackupsRepository.layer,
				BackupStaging.layer,
				BackupAccountCleanlinessLive,
				ObjectStorageServiceLive,
			),
		),
	),
);

export const BackupJobsLive = Layer.merge(
	ExportBackupJobLive.pipe(
		Layer.provide(ExportBackupOperationsLive),
		Layer.provide(
			Layer.mergeAll(
				BackupsRepository.layer,
				BackupStaging.layer,
				BackupExportSnapshotLive,
				ObjectStorageServiceLive,
			),
		),
	),
	RestoreBackupJobLive.pipe(
		Layer.provide(RestoreBackupOperationsLive),
		Layer.provide(
			Layer.mergeAll(
				BackupsRepository.layer,
				BackupStaging.layer,
				BackupRestoreWriterLive,
				PluginBackupRestoreLive,
				UploadServicesLive,
				ObjectStorageServiceLive,
				BackupAccountCleanlinessLive,
				FoldMarks.layer,
				PluginCatalogInvalidatorLive,
			),
		),
	),
);
