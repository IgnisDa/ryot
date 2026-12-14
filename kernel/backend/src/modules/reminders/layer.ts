import { Layer } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { EntityUserDataGraphRepository } from "#modules/entities/user-data/graph-repository";
import { NotificationAdmissionsLive } from "#modules/notifications/layer";
import { NotificationRunLedger } from "#modules/notifications/run-ledger";
import { PluginIngestionFence } from "#modules/plugins/packages/ingestion-fence";

import { RemindersRepository } from "./repository";
import { RemindersService } from "./service";
import { ReminderWorker } from "./worker";

const repositories = Layer.mergeAll(
	RemindersRepository.layer,
	EntitiesRepositoryLive,
	EntityUserDataGraphRepository.layer,
	NotificationRunLedger.layer,
	PluginIngestionFence.layer,
	DefinitionRepository.layer,
);

export const RemindersServiceLive = RemindersService.layer.pipe(Layer.provide(repositories));

export const ReminderWorkerLive = ReminderWorker.layer.pipe(
	Layer.provide(Layer.mergeAll(repositories, NotificationAdmissionsLive)),
);
