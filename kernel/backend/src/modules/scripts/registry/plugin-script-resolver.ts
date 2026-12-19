import type { DbError } from "@ryot-io/contract/errors";
import type { SandboxScriptId, UserId } from "@ryot-io/contract/schema/brands";
import { Context, type Effect } from "effect";

export type SandboxPluginScriptResolverValue = {
	findActiveScriptById: (
		scriptId: SandboxScriptId,
		executingUserId: null | UserId,
	) => Effect.Effect<null | ActiveSandboxScript, DbError>;
	findWorkflowScriptAvailableToUser: (
		userId: UserId,
		pluginId: string,
		workflowSlug: string,
		pluginInstallationId: string,
	) => Effect.Effect<null | ActiveSandboxScript, DbError>;
};

type ActiveSandboxScript = { readonly id: SandboxScriptId };

export class SandboxPluginScriptResolver extends Context.Service<
	SandboxPluginScriptResolver,
	SandboxPluginScriptResolverValue
>()(
	"@ryot-io/kernel-backend/modules/scripts/registry/plugin-script-resolver/SandboxPluginScriptResolver",
) {}
