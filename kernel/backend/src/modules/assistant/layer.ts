import { Effect, Layer } from "effect";

import { AuthServiceLive } from "#modules/accounts/auth/layer";
import { AgentWriteApprovals } from "#modules/agent-tools/execution";
import { AgentGuidance } from "#modules/agent-tools/guidance";
import { AgentToolsServiceLive } from "#modules/agent-tools/layer";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { PluginDraftServiceLive } from "#modules/plugins/layer";

import { AssistantProviderConfiguration } from "./provider-configuration";
import { AssistantModel } from "./provider-model";
import { AssistantRepository } from "./repository";
import { AssistantService } from "./service";
import { AssistantTurnRuntime } from "./turn-runtime";
import { AssistantWorkflowLive } from "./workflow-live";

const AssistantPersistenceLive = Layer.mergeAll(
	AssistantRepository.layer,
	PluginDraftServiceLive,
	AuthServiceLive,
);
export const AssistantServiceLive = AssistantService.layer.pipe(
	Layer.provide(AssistantProviderConfiguration.layer),
	Layer.provide(AssistantPersistenceLive),
);
const AssistantTurnRuntimeLive = AssistantTurnRuntime.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			AssistantPersistenceLive,
			AgentGuidance.layer,
			AgentToolsServiceLive,
			DefinitionCatalog.layer,
			AssistantProviderConfiguration.layer,
			AssistantModel.live,
		),
	),
);
export const AssistantWorkflowDefinitionsLive = AssistantWorkflowLive.pipe(
	Layer.provide(AssistantTurnRuntimeLive),
);
/** The approvals the writes of a turn's `execute` calls wait on. */
export const AssistantWriteApprovalsLive = Layer.effect(
	AgentWriteApprovals,
	Effect.map(AssistantTurnRuntime, (runtime) =>
		AgentWriteApprovals.of({
			expire: (owner, index) => runtime.expireWrite(owner, index).pipe(Effect.orDie),
			request: (owner, write) => runtime.requestWrite(owner, write).pipe(Effect.orDie),
			settle: (owner, index, outcome) =>
				runtime.settleWrite(owner, index, outcome).pipe(Effect.orDie),
		}),
	),
).pipe(Layer.provide(AssistantTurnRuntimeLive));
export const AssistantRecoveryLive = Layer.effectDiscard(
	Effect.flatMap(AssistantService, (service) => service.recover()),
);
