import { palette } from "@ryot-io/brand";
import { buildVersion } from "@ryot-io/contract/modules/system/version";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const config = defineConfig((_conf) => {
	return {
		tsconfig: "tsconfig.json",
		define: {
			"import.meta.env.RYOT_VERSION": JSON.stringify(buildVersion(process.env["RYOT_VERSION"])),
		},
		resolve: {
			tsconfigPaths: true,
			alias: [
				{
					find: /^@formatjs\/icu-messageformat-parser$/,
					replacement: "@formatjs/icu-messageformat-parser/no-parser.js",
				},
			],
		},
		server: {
			cors: true,
			allowedHosts: true,
			headers: { "Cache-Control": "no-store" },
			proxy: {
				"^/(?:api|\\.well-known)(?:/|$)": {
					ws: true,
					changeOrigin: true,
					target: "http://localhost:3000",
				},
			},
		},
		plugins: [
			devtools(),
			tailwindcss(),
			tanstackRouter({ target: "react", autoCodeSplitting: true }),
			viteReact(),
			{
				name: "ryot-theme-color",
				transformIndexHtml: () =>
					(["light", "dark"] as const).map((theme) => ({
						tag: "meta",
						injectTo: "head",
						attrs: {
							name: "theme-color",
							content: palette[theme].bg,
							media: `(prefers-color-scheme: ${theme})`,
						},
					})),
			},
		],
	};
});

export default config;
