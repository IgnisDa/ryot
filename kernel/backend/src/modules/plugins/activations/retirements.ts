import type { DbError } from "@ryot-io/contract/errors";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { Context, type Effect } from "effect";

import type { SchemaDataImpact } from "../packages/schema-evolution";

/**
 * An activation that rewrites its owner's stored rows in one transaction. `lock` runs first, `check`
 * decides under it whether any rows are still affected, and `written` activates the revision once
 * they were deleted or rewritten; nothing is written when `check` answers false. A failure of `check`
 * other than `DbError` refuses the activation and keeps what `check` wrote; any other failure rolls
 * everything back.
 */
export type PluginActivationRetirement<CheckError, WrittenError> = {
	readonly userId: UserId;
	readonly pluginId: PluginId;
	readonly base: PluginManifest;
	readonly manifest: PluginManifest;
	readonly lock: Effect.Effect<void, DbError>;
	readonly impacts: ReadonlyArray<SchemaDataImpact>;
	readonly check: Effect.Effect<boolean, CheckError>;
	readonly written: Effect.Effect<void, WrittenError>;
};

export class PluginActivationRetirements extends Context.Service<
	PluginActivationRetirements,
	{
		readonly commit: <CheckError, WrittenError>(
			input: PluginActivationRetirement<CheckError, WrittenError>,
		) => Effect.Effect<void, DbError | CheckError | WrittenError>;
	}
>()(
	"@ryot-io/kernel-backend/modules/plugins/activations/retirements/PluginActivationRetirements",
) {}
