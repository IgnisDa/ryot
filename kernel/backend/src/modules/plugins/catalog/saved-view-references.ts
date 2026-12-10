import type { DbError } from "@ryot-io/contract/errors";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { Context, Effect } from "effect";

export class PluginSavedViewReferences extends Context.Service<PluginSavedViewReferences>()(
	"@ryot-io/kernel-backend/modules/plugins/catalog/saved-view-references/PluginSavedViewReferences",
	{
		make: Effect.succeed({
			hasCustomSavedViewReferences: (
				_userId: UserId,
				_pluginInstallationId: string,
			): Effect.Effect<boolean, DbError> => Effect.succeed(false),
		}),
	},
) {}
