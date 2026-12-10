import type { CapacitorConfig } from "@capacitor/cli";
import { KeyboardResize } from "@capacitor/keyboard";

const config: CapacitorConfig = {
	webDir: "dist",
	appName: "Ryot",
	appId: "io.ryot.app",
	backgroundColor: "#0e0e0e",
	plugins: {
		LocalNotifications: { presentationOptions: [] },
		Keyboard: { autoBackdropColor: "dom", resize: KeyboardResize.None },
	},
};

export default config;
