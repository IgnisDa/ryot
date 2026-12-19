import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";
import { palette } from "@ryot-io/brand";

const config: CapacitorConfig = {
	webDir: "dist",
	appName: "Ryot",
	appId: "io.ryot.app",
	backgroundColor: palette.dark.bg,
	plugins: {
		LocalNotifications: { presentationOptions: [] },
		Keyboard: { autoBackdropColor: "dom", resize: KeyboardResize.None },
	},
};

export default config;
