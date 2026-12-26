import { Layer } from "effect";

import { EventSchemaReaderLive } from "#modules/definitions/layer";
import { EventsRepository } from "#modules/events/repository";
import { RelationshipsRepository } from "#modules/relationships/repository";

import { DeclaredLifecycleWorkLive } from "./lifecycle-work";
import { EntitiesRepositoryLive } from "./repository";

export const DeclaredLifecycleWorkProvidedLive = DeclaredLifecycleWorkLive.pipe(
	Layer.provide(
		Layer.mergeAll(
			EventsRepository.layer,
			EntitiesRepositoryLive,
			EventSchemaReaderLive,
			RelationshipsRepository.layer,
		),
	),
);
