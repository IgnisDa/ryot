import type { PluginHookTarget } from "@ryot-io/contract/modules/plugins/manifest/hooks";

import dataJsonChunks from "./kernel-scripts/data-json-chunks.sandbox";
import dataJson from "./kernel-scripts/data-json.sandbox";
import notification from "./kernel-scripts/notification.sandbox";

export const kernelScripts = [
	{ ...notification.manifest, entry: "notification.sandbox.ts" },
	{ ...dataJson.manifest, entry: "data-json.sandbox.ts" },
	{ ...dataJsonChunks.manifest, entry: "data-json-chunks.sandbox.ts" },
] as const;

export const kernelAutomationTargets = new Map<string, ReadonlyArray<PluginHookTarget>>([
	[notification.manifest.slug, notification.trigger.targets],
]);
