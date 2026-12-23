import { Layer } from "effect";

import { ChangeSetsLive } from "#modules/changes/layer";
import { RelationshipSchemaReaderLive } from "#modules/definitions/layer";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { RelationshipsRepository } from "#modules/relationships/repository";

import { CollectionsRepository } from "./repository";
import { CollectionsService } from "./service";

const CollectionsRepositoryLive = CollectionsRepository.layer.pipe(
	Layer.provide(DefinitionRepository.layer),
);

export const CollectionsServiceLive = CollectionsService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(CollectionsRepositoryLive, RelationshipSchemaReaderLive, ChangeSetsLive),
	),
);

export const CollectionOrderingDependencies = Layer.mergeAll(
	CollectionsRepositoryLive,
	EntitiesRepository.layer,
	RelationshipsRepository.layer,
).pipe(Layer.provide(DefinitionRepository.layer));
