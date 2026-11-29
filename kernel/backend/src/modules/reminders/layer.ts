import { Effect, Layer } from "effect";

import { LifecycleServicesLive } from "#modules/automations/layer";
import { AutomationRunRepository } from "#modules/automations/run-repository";
import { AutomationTriggerPayloads } from "#modules/automations/trigger-payloads";
import { ChangeSetsLive } from "#modules/changes/layer";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { EntityUserDataGraphRepository } from "#modules/entities/user-data/graph-repository";
import { NotificationRunLedger } from "#modules/notifications/run-ledger";
import { NotificationSourcePolicy } from "#modules/notifications/source-policy";
import { PluginRepositoryLive } from "#modules/plugins/packages/repository-layer";

import { RemindersRepository } from "./repository";
import { RemindersService } from "./service";
import { ReminderWorker } from "./worker";

const repositories = Layer.mergeAll(
	AutomationRunRepository.layer,
	AutomationTriggerPayloads.layer,
	RemindersRepository.layer,
	EntitiesRepositoryLive,
	EntityUserDataGraphRepository.layer,
	NotificationRunLedger.layer,
	PluginRepositoryLive,
	DefinitionRepository.layer,
);

export const RemindersServiceLive = RemindersService.layer.pipe(Layer.provide(repositories));

export const ReminderWorkerLive = ReminderWorker.layer.pipe(
	Layer.provide(Layer.mergeAll(repositories, LifecycleServicesLive, ChangeSetsLive)),
);

export const ReminderNotificationSourcePolicyLive = Layer.effect(
	NotificationSourcePolicy,
	Effect.gen(function* () {
		const repository = yield* RemindersRepository;
		return { authorize: repository.authorizeRun };
	}),
).pipe(Layer.provide(RemindersRepository.layer));
