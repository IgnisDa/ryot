import type { PluginHook } from "@ryot-io/contract/modules/plugins/manifest/hooks";
import type { PluginId, UserId } from "@ryot-io/contract/schema/brands";

export type BatchHookPin = {
	readonly targetOwners: ReadonlyArray<null | string | undefined>;
	readonly payload: {
		readonly hook: PluginHook;
		readonly scriptSlug: string;
		readonly scriptContentHash: string;
	};
	readonly references: {
		readonly pluginId: PluginId;
		readonly sandboxScriptId: string;
		readonly pluginRevisionId: string;
		readonly scopeUserId: null | UserId;
		readonly pluginConfigRevisionId: null | string;
	};
};
