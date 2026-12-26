import { Capacitor } from "@capacitor/core";
import type { PluginClientCapability } from "@ryot-io/contract/modules/plugins/manifest/client";

const available: Record<PluginClientCapability, (native: boolean) => boolean> = {
	haptics: (native) => native && Capacitor.isPluginAvailable("Haptics"),
	"live-activities": () =>
		Capacitor.getPlatform() === "ios" && Capacitor.isPluginAvailable("RyotLiveActivities"),
	"scheduled-alerts": (native) =>
		native
			? Capacitor.isPluginAvailable("LocalNotifications")
			: typeof Notification !== "undefined",
	"keep-awake": (native) =>
		native
			? Capacitor.isPluginAvailable("KeepAwake")
			: typeof navigator !== "undefined" && "wakeLock" in navigator,
	"file-sharing": (native) =>
		native
			? Capacitor.isPluginAvailable("Share") && Capacitor.isPluginAvailable("Filesystem")
			: typeof document !== "undefined" && "download" in document.createElement("a"),
};

export const pluginCapabilityAvailable = (capability: PluginClientCapability): boolean =>
	available[capability](Capacitor.isNativePlatform());
