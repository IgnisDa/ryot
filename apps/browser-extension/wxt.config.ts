import { buildVersion } from "@ryot-io/development/version";
import tailwindcss from "@tailwindcss/vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { defineConfig } from "wxt";

import { chromeKey, firefoxId } from "./src/identity";

export default defineConfig({
	srcDir: "src",
	outDir: "dist",
	manifestVersion: 3,
	webExt: { disabled: true },
	modules: ["@wxt-dev/module-react", "@wxt-dev/auto-icons"],
	vite: () => ({
		plugins: [tailwindcss(), tsconfigPaths()],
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
	manifest: ({ browser }) => ({
		incognito: "not_allowed",
		name: "Ryot Browser Extension",
		optional_host_permissions: ["*://*/*"],
		permissions: ["alarms", "identity", "idle", "scripting", "storage"],
		// Firefox's default policy upgrades requests to HTTPS, which self-hosted servers may not have.
		content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'" },
		description:
			"Records what you allow from the websites you use, on Ryot Cloud or your own server.",
		...(browser === "firefox"
			? {
					browser_specific_settings: {
						gecko: {
							id: firefoxId,
							strict_min_version: "128.0",
							data_collection_permissions: { required: ["browsingActivity", "websiteContent"] },
						},
					},
				}
			: { key: chromeKey, minimum_chrome_version: "126" }),
	}),
});
