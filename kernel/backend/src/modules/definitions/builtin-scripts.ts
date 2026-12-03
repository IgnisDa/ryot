import { manifest as dataJsonChunksManifest } from "./kernel-scripts/data-json-chunks.sandbox";
import { manifest as dataJsonManifest } from "./kernel-scripts/data-json.sandbox";
import { manifest as notificationManifest } from "./kernel-scripts/notification.sandbox";

export const kernelScripts = [
	{ ...notificationManifest, entry: "notification.sandbox.ts" },
	{ ...dataJsonManifest, entry: "data-json.sandbox.ts" },
	{ ...dataJsonChunksManifest, entry: "data-json-chunks.sandbox.ts" },
] as const;
