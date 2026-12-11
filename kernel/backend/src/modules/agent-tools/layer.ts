import { Layer } from "effect";

import { AuthServiceLive } from "#modules/accounts/auth/layer";
import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { IdempotencyKeys } from "#modules/mutations/idempotency";
import { PageAuthoringServiceLive } from "#modules/pages/authoring/layer";
import { PluginRuntimeResolverLive } from "#modules/plugins/catalog/runtime-resolver";
import { PluginWorkspaceServiceLive } from "#modules/plugins/layer";
import { OperationsServiceLive } from "#modules/plugins/operations/layer";
import { RyotQLService } from "#modules/ryotql/service";
import { SavedViewsServiceLive } from "#modules/saved-views/layer";
import { SandboxCompiler } from "#modules/scripts/registry/compiler";

import { CapabilityCatalog } from "./catalog";
import { AgentDocs } from "./docs";
import { AgentCapabilityCallsLive } from "./execution";
import { KernelCapabilities } from "./kernel-capabilities";
import { AgentToolsService } from "./service";

const CapabilityCatalogLive = CapabilityCatalog.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			KernelCapabilities.layer.pipe(
				Layer.provide(
					Layer.mergeAll(
						PageAuthoringServiceLive,
						SavedViewsServiceLive,
						RyotQLService.layer,
						DefinitionCatalog.layer,
						DefinitionRepository.layer,
					),
				),
			),
			DefinitionCatalog.layer,
			PluginRuntimeResolverLive,
			OperationsServiceLive,
			RyotQLService.layer,
		),
	),
);

export const AgentToolsServiceLive = AgentToolsService.layer.pipe(
	Layer.provide(
		Layer.mergeAll(
			AuthServiceLive,
			AgentDocs.layer,
			PageAuthoringServiceLive,
			PluginWorkspaceServiceLive,
			PluginRuntimeResolverLive,
			OperationsServiceLive,
			CapabilityCatalogLive,
			SandboxCompiler.layer,
			IdempotencyKeys.layer,
		),
	),
);

/** Runs the capability calls of model-written code; boot supplies the assistant's write approvals. */
export const AgentCapabilityCallsProvidedLive = AgentCapabilityCallsLive.pipe(
	Layer.provide(Layer.mergeAll(AuthServiceLive, CapabilityCatalogLive)),
);
