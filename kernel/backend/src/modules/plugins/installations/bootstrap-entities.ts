import type { InternalError } from "@ryot-io/contract/errors";
import type { PluginUserBootstrapEntity } from "@ryot-io/contract/modules/plugins/manifest/scripts";
import type { PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { Context, type Effect } from "effect";

export type PluginBootstrapEntitiesInput = {
	readonly userId: UserId;
	readonly entrySlug: string;
	readonly installedAt: Date;
	readonly pluginId: PluginId;
	readonly executionId: string;
	readonly accountUserId: UserId;
	readonly installationId: string;
	readonly entities: ReadonlyArray<PluginUserBootstrapEntity>;
};

export class PluginBootstrapEntities extends Context.Service<
	PluginBootstrapEntities,
	{ readonly ensure: (input: PluginBootstrapEntitiesInput) => Effect.Effect<void, InternalError> }
>()(
	"@ryot-io/kernel-backend/modules/plugins/installations/bootstrap-entities/PluginBootstrapEntities",
) {}
