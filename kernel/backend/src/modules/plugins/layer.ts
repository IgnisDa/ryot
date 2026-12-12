import { DbError } from "@ryot-io/contract/errors";
import { PluginId } from "@ryot-io/contract/schema/brands";
import { PluginBuildUnavailable } from "@ryot-io/plugin-build/diagnostics";
import { Effect, Layer } from "effect";

import { AuthRepository } from "#modules/accounts/auth/repository";
import { ObjectStorageServiceLive, UploadServicesLive } from "#modules/assets/layer";
import { PluginActivationRetirementsRuntimeLive } from "#modules/changes/layer";
import { DefinitionRepository } from "#modules/definitions/repository";
import { FoldMarks } from "#modules/derived-values/marks";
import { IngestionRetirementLive } from "#modules/imports/layer";
import { IngestionRetirement } from "#modules/imports/retirement-service";
import { IntegrationsRepository } from "#modules/integrations/repository";
import { NotificationAdmissionsLive } from "#modules/notifications/layer";
import { SavedViewPluginReferencesProvidedLive } from "#modules/saved-views/layer";
import { SandboxWorkflowReferenceRepository } from "#modules/scripts/registry/workflow-references";

import { PluginPendingActivationRepository } from "./activations/repository";
import { PluginActivationRetirements } from "./activations/retirements";
import { PluginSourceBuilder } from "./builds/builder";
import {
	PluginCatalogHub,
	PluginCatalogInvalidator,
	PluginCatalogInvalidatorLive,
	PluginInvalidationSubscriber,
} from "./catalog/events";
import { PluginCatalogVersions } from "./catalog/version";
import {
	PluginInstallationLifecycleDispatcher,
	PluginInstallationLifecycleDispatcherLive,
} from "./installations/job";
import { PluginInstallationRepository } from "./installations/repository";
import { PluginInstallationService } from "./installations/service";
import { PluginBackupRestore } from "./packages/backup-restore";
import { PluginIngestionLock } from "./packages/ingestion-lock";
import { PluginIngestionRetirement } from "./packages/ingestion-retirement";
import { PluginIngestionService } from "./packages/ingestion-service";
import { PluginRepository } from "./packages/repository";
import { PluginRevisionActivation } from "./packages/revision-activation";
import { ScriptGarbageCollectorLive } from "./packages/script-garbage-collector";
import { SystemPlugins } from "./packages/system";
import { SystemPluginBootstrap } from "./packages/system-bootstrap";
import { PluginValidationWorker } from "./packages/validation-worker";
import { PluginPublishers } from "./publishers/service";
import { PluginSources } from "./sources/service";
import { PluginWorkspaceRepository } from "./workspaces/repository";
import { PluginWorkspaceService } from "./workspaces/service";

export const PluginRevisionActivationLive = Layer.effect(
	PluginRevisionActivation,
	Effect.gen(function* () {
		const integrations = yield* IntegrationsRepository;
		const folds = yield* FoldMarks;
		return {
			activated: (pluginId: string) =>
				integrations
					.refreshClientProviderSpecificsForPlugin(pluginId)
					.pipe(Effect.andThen(folds.queueRevisionReplays(PluginId.make(pluginId)))),
		};
	}),
).pipe(Layer.provide(Layer.merge(IntegrationsRepository.layer, FoldMarks.layer)));

const PluginIngestionLockLive = PluginIngestionLock.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			PluginRepository.layer,
			PluginInstallationRepository.layer,
			PluginRevisionActivationLive,
			SystemPlugins.layer,
		),
	),
);

export const PluginPublishersLive = PluginPublishers.layer.pipe(
	Layer.provide(Layer.merge(AuthRepository.layer, PluginRepository.layer)),
);

export const PluginSourcesLive = PluginSources.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			PluginRepository.layer,
			PluginWorkspaceRepository.layer,
			PluginInstallationRepository.layer,
		),
	),
);

const PluginSourceBuilderLive = PluginSourceBuilder.layer.pipe(Layer.provide(PluginSourcesLive));

export const PluginCatalogHubLive = PluginCatalogHub.layer.pipe(
	Layer.provide(PluginCatalogVersions.layer),
);

export const PluginInvalidationSubscriberLive = PluginInvalidationSubscriber.layer.pipe(
	Layer.provide(PluginCatalogHubLive),
);

const pluginIngestionRetirement = Layer.effect(
	PluginIngestionRetirement,
	Effect.map(IngestionRetirement, (retirement) => ({
		retire: (input: Parameters<PluginIngestionRetirement["Service"]["retire"]>[0]) =>
			retirement
				.retire(input)
				.pipe(Effect.mapError((error) => new DbError({ message: String(error) }))),
	})),
).pipe(Layer.provide(IngestionRetirementLive));

export const PluginIngestionServiceLive = PluginIngestionService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			PluginRevisionActivationLive,
			PluginRepository.layer,
			PluginInstallationRepository.layer,
			DefinitionRepository.layer,
			SystemPlugins.layer,
			PluginCatalogInvalidatorLive,
			pluginIngestionRetirement,
			PluginValidationWorker.layer,
		),
	),
);

const installationRepositories = Layer.mergeAll(
	DefinitionRepository.layer,
	PluginPendingActivationRepository.layer,
	PluginWorkspaceRepository.layer,
	PluginIngestionLockLive,
	PluginPublishersLive,
	PluginRepository.layer,
	PluginInstallationRepository.layer,
	SandboxWorkflowReferenceRepository.layer,
	SystemPlugins.layer,
	NotificationAdmissionsLive,
	FoldMarks.layer,
);

// Migrations never install private plugins: they run without the sandbox their builds need, and
// activate nothing that rewrites stored rows.
const migrationActivationRetirements = Layer.succeed(PluginActivationRetirements, {
	commit: () =>
		Effect.fail(
			new DbError({ message: "Plugin activations do not rewrite data while migrations run" }),
		),
});

const migrationPluginSourceBuilder = Layer.succeed(
	PluginSourceBuilder,
	PluginSourceBuilder.of({
		build: () =>
			Effect.fail(
				new PluginBuildUnavailable({ message: "Plugins are not built while migrations run" }),
			),
	}),
);

export const PluginInstallationMigrationLive = PluginInstallationService.layerMigration.pipe(
	Layer.provide(
		Layer.mergeAll(
			installationRepositories,
			migrationPluginSourceBuilder,
			migrationActivationRetirements,
			pluginIngestionRetirement,
			PluginCatalogInvalidator.layer,
			PluginInstallationLifecycleDispatcher.layer,
			UploadServicesLive,
			ObjectStorageServiceLive,
			SavedViewPluginReferencesProvidedLive,
		),
	),
);

export const PluginInstallationRuntimeLive = PluginInstallationService.layerRuntime.pipe(
	Layer.provide(
		Layer.mergeAll(
			installationRepositories,
			PluginSourceBuilderLive,
			PluginActivationRetirementsRuntimeLive,
			pluginIngestionRetirement,
			PluginInstallationLifecycleDispatcherLive,
			UploadServicesLive,
			ObjectStorageServiceLive,
			SavedViewPluginReferencesProvidedLive,
			PluginCatalogInvalidatorLive,
		),
	),
);

export const PluginWorkspaceServiceLive = PluginWorkspaceService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			installationRepositories,
			PluginSourceBuilderLive,
			PluginInstallationRuntimeLive,
			PluginCatalogInvalidatorLive,
		),
	),
);

export const PluginBackupRestoreLive = PluginBackupRestore.layer.pipe(
	Layer.provide(
		Layer.mergeAll(PluginRepository.layer, DefinitionRepository.layer, PluginIngestionLockLive),
	),
);

export const SystemPluginIngestionLive = SystemPluginBootstrap.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			PluginIngestionServiceLive,
			PluginRepository.layer,
			DefinitionRepository.layer,
			ScriptGarbageCollectorLive,
			PluginInstallationMigrationLive,
			SystemPlugins.layer,
		),
	),
);
