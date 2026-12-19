import { buildVersion } from "@ryot-io/development/version";
import tailwindcss from "@tailwindcss/vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "wxt";

export default defineConfig({
	srcDir: "src",
	outDir: "dist",
	webExt: { disabled: true },
	modules: ["@wxt-dev/module-react", "@wxt-dev/auto-icons"],
	manifest: {
		permissions: ["storage"],
		name: "Ryot Browser Extension",
		host_permissions: ["<all_urls>"],
		description:
			"Tracks what you watch on streaming sites in Ryot, on Ryot Cloud or your own server.",
	},
	vite: () => ({
		plugins: [tailwindcss(), tsconfigPaths({ ignoreConfigErrors: true })],
		define: { "import.meta.env.RYOT_VERSION": JSON.stringify(buildVersion) },
		resolve: {
			alias: [
				{
					find: /^@formatjs\/icu-messageformat-parser$/,
					replacement: "@formatjs/icu-messageformat-parser/no-parser.js",
				},
			],
		},
	}),
});
