import { Schema } from "@ryot-app/plugin-kit/effect";

export const inventoryReconcileInput = Schema.Struct({ runId: Schema.NonEmptyString });
export const inventoryReconcileOutput = Schema.Struct({ done: Schema.Boolean });

export const authoritativeMediaInventoryAdapters = new Set([
	"integration.plex-yank",
	"integration.emby-inventory",
	"integration.jellyfin-inventory",
]);
