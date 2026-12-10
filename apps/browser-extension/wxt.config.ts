import tailwindcss from "@tailwindcss/vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "wxt";

export default defineConfig({
	srcDir: "src",
	outDir: "dist",
	webExt: { disabled: true },
	modules: ["@wxt-dev/module-react", "@wxt-dev/auto-icons"],
	vite: () => ({
		plugins: [tailwindcss(), tsconfigPaths({ ignoreConfigErrors: true })],
		define: { "import.meta.env.RYOT_VERSION": JSON.stringify(process.env["RYOT_VERSION"]) },
	}),
	manifest: {
		permissions: ["storage"],
		name: "Ryot Browser Extension",
		host_permissions: ["<all_urls>"],
		description:
			"Tracks what you watch on streaming sites in Ryot, on Ryot Cloud or your own server.",
	},
});
