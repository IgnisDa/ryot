import { Capacitor } from "@capacitor/core";
import type { PluginClientCapability } from "@ryot-io/contract/modules/plugins/manifest";

export const pluginCapabilityAvailable = (capability: PluginClientCapability): boolean => {
	const platform = Capacitor.getPlatform();
	if (platform === "ios") {
		return false;
	}
	const android = platform === "android";
	switch (capability) {
		case "haptics":
			return android && Capacitor.isPluginAvailable("Haptics");
		case "keep-awake":
			return android
				? Capacitor.isPluginAvailable("KeepAwake")
				: typeof navigator !== "undefined" && "wakeLock" in navigator;
		case "file-sharing":
			return android
				? Capacitor.isPluginAvailable("Share") && Capacitor.isPluginAvailable("Filesystem")
				: typeof document !== "undefined" && "download" in document.createElement("a");
		case "live-activities":
			break;
		case "scheduled-alerts":
			return android
				? Capacitor.isPluginAvailable("LocalNotifications")
				: typeof Notification !== "undefined";
	}
	return false;
};
