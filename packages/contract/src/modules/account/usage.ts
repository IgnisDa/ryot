import { Schema } from "effect";

import { ManifestText } from "../plugins/manifest-text";

/** Names where in the app a write was started, for usage statistics. */
export const USAGE_PLACE_HEADER = "x-ryot-place";

export const usageScreens = [
	"home",
	"search",
	"item",
	"list",
	"plugin",
	"trackers",
	"assistant",
	"settings",
	"other",
] as const;
export const UsageScreen = Schema.Literals(usageScreens);
export type UsageScreen = typeof UsageScreen.Type;

/** A screen, or the control on one that started the write. */
export const UsagePlace = Schema.Literals([
	...usageScreens,
	"log",
	"pinned",
	"first-steps",
	"follow-up",
]);
export type UsagePlace = typeof UsagePlace.Type;

/** A kind of item whose activity is counted, named by the plugin that declares it. */
export const UsageKind = Schema.Struct({ name: ManifestText, packageId: Schema.String });
