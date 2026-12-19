import { Layer } from "effect";

import { EventSchemaReaderLive } from "#modules/definitions/layer";
import { EventsRepository } from "#modules/events/repository";
import { RelationshipsRepository } from "#modules/relationships/repository";

import { EnrichmentRequests } from "./enrichment/requests";
import { DeclaredLifecycleWorkLive } from "./lifecycle-work";
import { PluginMembershipWrites } from "./plugin-memberships";
import { EntitiesRepositoryLive } from "./repository";
import { EntityGraphCollector } from "./retention/collector";
import { EntityRetentionRepository } from "./retention/repository";

export const EntityGraphCollectorLive = EntityGraphCollector.layer.pipe(
	Layer.provide(Layer.merge(EntityRetentionRepository.layer, EnrichmentRequests.layer)),
);

export const DeclaredLifecycleWorkProvidedLive = DeclaredLifecycleWorkLive.pipe(
	Layer.provide(
		PluginMembershipWrites.layer.pipe(
			Layer.provide(
				Layer.mergeAll(
					EventsRepository.layer,
					EntitiesRepositoryLive,
					EventSchemaReaderLive,
					RelationshipsRepository.layer,
				),
			),
		),
	),
);
