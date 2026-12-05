import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import starlightLinksValidator from "starlight-links-validator";
import starlightLlmActions from "starlight-llm-actions";

const section = (label: string, directory: string, options: { collapsed?: boolean } = {}) => ({
	label,
	...options,
	items: [{ autogenerate: { directory } }],
});

const providers = ["movies-and-shows", "music", "anime-and-manga", "books", "video-games", "trakt"];

export default defineConfig({
	server: { port: 3002 },
	build: { format: "file" },
	site: "https://docs.ryot.io",
	redirects: {
		"/guides/mcp": "/concepts/mcp",
		"/backups": "/self-hosting/backups",
		"/migration": "/self-hosting/upgrading",
		"/deployment": "/self-hosting/deployment",
		"/contributing": "/community/contributing",
		"/concepts/pro-key": "/self-hosting/pro-key",
		"/configuration": "/self-hosting/configuration",
		"/concepts/overview": "/concepts/how-ryot-works",
		"/guides/private-plugins": "/plugins/installing",
		"/guides/custom-media": "/apps/media/custom-media",
		"/migration/older": "/self-hosting/upgrading/older",
		"/guides/file-storage": "/self-hosting/file-storage",
		"/guides/authentication": "/self-hosting/authentication",
		"/concepts/history-correction": "/apps/media/history-correction",
		...Object.fromEntries(
			providers.map((page) => [`/guides/${page}`, `/self-hosting/providers/${page}`]),
		),
	},
	integrations: [
		starlight({
			title: "Ryot",
			lastUpdated: true,
			favicon: "/favicon.png",
			customCss: ["./src/styles/theme.css"],
			description: "Learn how to use, self-host and extend Ryot.",
			editLink: { baseUrl: "https://github.com/ignisda/ryot/edit/main/apps/docs/" },
			components: {
				Hero: "./src/components/Hero.astro",
				SiteTitle: "./src/components/SiteTitle.astro",
			},
			social: [
				{ icon: "github", label: "GitHub", href: "https://github.com/ignisda/ryot" },
				{ icon: "discord", label: "Discord", href: "https://discord.gg/D9XTg2a7R8" },
			],
			plugins: [
				starlightLinksValidator(),
				starlightLlmActions({
					linkAlternate: true,
					renderMarkdown: "simple",
					llmsTxt: {
						subsets: [
							{
								label: "Plugin authoring",
								paths: ["plugins/overview", "plugins/authoring/**", "plugins/reference/**"],
								description:
									"how to build, test and distribute a Ryot plugin, with the full reference",
							},
						],
					},
				}),
			],
			sidebar: [
				section("Start here", "getting-started"),
				{
					label: "Everyday use",
					items: [
						"concepts/how-ryot-works",
						"concepts/sidebar",
						"concepts/views",
						"concepts/search",
						"concepts/adding-items",
						"concepts/calendar",
						"concepts/analytics",
						"concepts/preferences",
						"concepts/account-and-security",
						"concepts/mobile-apps",
					],
				},
				{
					label: "Features",
					items: [
						"concepts/collections",
						"concepts/sharing",
						"concepts/reminders",
						"concepts/notifications",
						"concepts/ryo",
						"concepts/pages",
						"concepts/mcp",
					],
				},
				{
					label: "Apps",
					items: [section("Media", "apps/media"), section("Fitness", "apps/fitness")],
				},
				{
					label: "Bring your data",
					items: [
						section("Importing", "importing", { collapsed: true }),
						section("Integrations", "integrations", { collapsed: true }),
					],
				},
				{
					label: "Plugins",
					items: [
						"plugins/overview",
						"plugins/installing",
						section("Build a plugin", "plugins/authoring"),
						section("Reference", "plugins/reference", { collapsed: true }),
					],
				},
				{
					label: "Self-hosting",
					items: [
						"self-hosting/configuration",
						"self-hosting/deployment",
						"self-hosting/file-storage",
						"self-hosting/authentication",
						"self-hosting/backups",
						"self-hosting/pro-key",
						"self-hosting/telemetry",
						section("Metadata providers", "self-hosting/providers", { collapsed: true }),
						{
							collapsed: true,
							label: "Upgrading",
							items: ["self-hosting/upgrading", "self-hosting/upgrading/older"],
						},
					],
				},
				section("Community", "community"),
			],
		}),
	],
});
