import { Layer } from "effect";

import { LifecycleServicesLive, SignalEmissionServiceLive } from "#modules/automations/layer";
import { FoldMarks } from "#modules/derived-values/marks";
import { EnrichmentRequests } from "#modules/entities/enrichment/requests";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { EntitiesService } from "#modules/entities/service";
import { EntityUserDataServiceLive } from "#modules/entities/user-data/layer";
import { DomainWriteChecksLive } from "#modules/entities/write-context";
import { EventMutationsLive } from "#modules/events/layer";
import { EventsRepository } from "#modules/events/repository";
import { NotificationsServiceLive } from "#modules/notifications/layer";
import { PluginUserSettingsWriterLive } from "#modules/plugins/preferences/user-settings-writer";
import { RelationshipsServiceLive } from "#modules/relationships/layer";
import { SandboxRepository } from "#modules/scripts/registry/repository";

import { PluginBootstrapEntitiesLive } from "./plugin-bootstrap-entities";
import { ScriptChangesLayer } from "./script-changes";
import { ChangeSets } from "./service";

export const ChangeSetsLive = ChangeSets.layer.pipe(
	Layer.provide(EntitiesService.layer),
	Layer.provide(
		Layer.mergeAll(
			EntitiesRepositoryLive,
			EnrichmentRequests.layer,
			DomainWriteChecksLive,
			EntityUserDataServiceLive,
			EventMutationsLive,
			EventsRepository.layer,
			RelationshipsServiceLive,
			LifecycleServicesLive,
			SignalEmissionServiceLive,
			NotificationsServiceLive,
			FoldMarks.layer,
			SandboxRepository.layer,
			PluginUserSettingsWriterLive,
		),
	),
);

export const ScriptChangesLive = ScriptChangesLayer.pipe(Layer.provide(ChangeSetsLive));

export const PluginBootstrapEntitiesRuntimeLive = PluginBootstrapEntitiesLive.pipe(
	Layer.provide(ChangeSetsLive),
);
