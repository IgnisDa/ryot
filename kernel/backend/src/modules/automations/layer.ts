import { Layer } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { ScriptGarbageCollector } from "#modules/garbage-collection/scripts";
import { PluginRepositoryLive } from "#modules/plugins/packages/repository-layer";
import { RelationshipsRepository } from "#modules/relationships/repository";
import { ScriptRunRepository } from "#modules/scripts/history/repository";
import { SandboxRepository } from "#modules/scripts/registry/repository";
import { JobQueue } from "#platform/jobs/queue";

import { NotificationSubscriptionsService } from "./notification-subscriptions-service";
import { LifecyclePlannerLive } from "./planner";
import { AutomationPlannerResolver } from "./planner-resolver";
import { LifecyclePoliciesLive } from "./policies";
import { AutomationsRepository } from "./repository";
import { AutomationRetention } from "./retention";
import { AutomationRunOperationsLive } from "./run-job-live";
import { SignalEmissionService } from "./signal-service";
import { AutomationTriggerRepository } from "./trigger-repository";

const plannerResolver = AutomationPlannerResolver.layer.pipe(
	Layer.provide(PluginRepositoryLive),
	Layer.provide(DefinitionRepository.layer),
);

export const LifecyclePlannerServiceLive = LifecyclePlannerLive.pipe(
	Layer.provide(
		Layer.mergeAll(
			plannerResolver,
			AutomationTriggerRepository.layer,
			ScriptRunRepository.layer,
			JobQueue.layer,
		),
	),
);

export const LifecyclePoliciesServiceLive = LifecyclePoliciesLive.pipe(
	Layer.provide(Layer.mergeAll(plannerResolver, SandboxRepository.layer, EntitiesRepositoryLive)),
);

export const LifecycleServicesLive = Layer.mergeAll(
	LifecyclePlannerServiceLive,
	LifecyclePoliciesServiceLive,
);

export const AutomationRunOperationsServiceLive = AutomationRunOperationsLive.pipe(
	Layer.provide(
		Layer.mergeAll(
			ScriptRunRepository.layer,
			AutomationTriggerRepository.layer,
			SandboxRepository.layer,
		),
	),
);

export const AutomationRetentionLive = AutomationRetention.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			ScriptRunRepository.layer,
			AutomationTriggerRepository.layer,
			ScriptGarbageCollector.layer.pipe(Layer.provide(PluginRepositoryLive)),
		),
	),
);

export const NotificationSubscriptionsServiceLive = NotificationSubscriptionsService.layer.pipe(
	Layer.provide(Layer.merge(AutomationsRepository.layer, DefinitionRepository.layer)),
);

export const SignalEmissionServiceLive = SignalEmissionService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			LifecyclePlannerServiceLive,
			AutomationTriggerRepository.layer,
			EntitiesRepositoryLive,
			RelationshipsRepository.layer,
		),
	),
	Layer.provide(PluginRepositoryLive),
	Layer.provide(DefinitionRepository.layer),
);
