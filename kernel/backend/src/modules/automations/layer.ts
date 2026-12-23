import { Layer } from "effect";

import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepositoryLive } from "#modules/entities/repository";
import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { PluginIngestionFence } from "#modules/plugins/packages/ingestion-fence";
import { ScriptGarbageCollectorLive } from "#modules/plugins/packages/script-garbage-collector";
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
import { SignalEmissionService } from "./signal-service";

const plannerResolver = AutomationPlannerResolver.layer.pipe(
	Layer.provide(PluginRuntimeResolverLive),
	Layer.provide(DefinitionRepository.layer),
);

export const LifecyclePlannerServiceLive = LifecyclePlannerLive.pipe(
	Layer.provide(Layer.mergeAll(plannerResolver, ScriptRunRepository.layer, JobQueue.layer)),
);

export const LifecyclePoliciesServiceLive = LifecyclePoliciesLive.pipe(
	Layer.provide(Layer.mergeAll(plannerResolver, SandboxRepository.layer, EntitiesRepositoryLive)),
);

export const LifecycleServicesLive = Layer.mergeAll(
	LifecyclePlannerServiceLive,
	LifecyclePoliciesServiceLive,
);

export const AutomationRetentionLive = AutomationRetention.layer.pipe(
	Layer.provide(Layer.mergeAll(ScriptRunRepository.layer, ScriptGarbageCollectorLive)),
);

export const NotificationSubscriptionsServiceLive = NotificationSubscriptionsService.layer.pipe(
	Layer.provide(Layer.merge(AutomationsRepository.layer, DefinitionRepository.layer)),
);

export const SignalEmissionServiceLive = SignalEmissionService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			LifecyclePlannerServiceLive,
			EntitiesRepositoryLive,
			RelationshipsRepository.layer,
		),
	),
	Layer.provide(PluginIngestionFence.layer),
	Layer.provide(DefinitionRepository.layer),
);
