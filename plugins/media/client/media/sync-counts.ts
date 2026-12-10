import type { EntitySyncState } from "@ryot-io/plugin-kit/schema";
import { fieldSyncState, isEnrichmentActive } from "@ryot-io/plugin-ui-sdk/sync";

import type { MediaImageAsset } from "../../shared/media-image";

export type MediaSyncCounts = { readonly populating: number; readonly translating: number };

export const mediaSyncCounts = <Item extends EntitySyncState>(
	items: readonly Item[],
	artOf: (item: Item) => undefined | MediaImageAsset,
): MediaSyncCounts => ({
	translating: items.filter((item) => isEnrichmentActive(item.translationStatus)).length,
	populating: items.filter((item) => fieldSyncState(artOf(item), item) === "pending").length,
});
