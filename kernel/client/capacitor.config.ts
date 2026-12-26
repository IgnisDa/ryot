import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";
import { brand } from "@ryot-io/brand";

const config: CapacitorConfig = {
	webDir: "dist",
	appName: "Ryot",
	appId: "io.ryot.app",
	plugins: {
		Keyboard: { autoBackdropColor: "dom", resize: KeyboardResize.None },
		LocalNotifications: {
			iconColor: brand.ember,
			presentationOptions: [],
			smallIcon: "ic_stat_ryot",
		},
	},
};

export default config;
