import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";
import { brand, palette } from "@ryot-io/brand";

const config: CapacitorConfig = {
	webDir: "dist",
	appName: "Ryot",
	appId: "io.ryot.app",
	backgroundColor: palette.dark.bg,
	plugins: {
		LocalNotifications: {
			iconColor: brand.ember,
			presentationOptions: [],
			smallIcon: "ic_stat_ryot",
		},
		Keyboard: { autoBackdropColor: "dom", resize: KeyboardResize.None },
	},
};

export default config;
