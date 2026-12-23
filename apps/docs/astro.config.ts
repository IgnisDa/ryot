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
const media = [
	"tracking",
	"history-correction",
	"reviews",
	"library",
	"people-and-groups",
	"monitoring",
	"custom-media",
];
const fitness = [
	"workouts",
	"workout-history",
	"templates",
	"exercises",
	"measurements",
	"settings",
];
const integrations = {
	emby: "emby-playback",
	"youtube-music": "youtube",
	"plex-yank": "plex-library",
	"plex-sink": "plex-playback",
	"emby-inventory": "emby-library",
	"jellyfin-sink": "jellyfin-playback",
	"jellyfin-inventory": "jellyfin-library",
	"jellyfin-push": "jellyfin-watched-status",
};

export default defineConfig({
	server: { port: 3002 },
	build: { format: "file" },
	site: "https://docs.ryot.io",
	redirects: {
		"/guides/mcp": "/concepts/mcp",
		"/backups": "/self-hosting/backups",
		"/concepts/pages": "/concepts/sidebar",
		"/migration": "/self-hosting/upgrading",
		"/deployment": "/self-hosting/deployment",
		"/contributing": "/community/contributing",
		"/concepts/pro-key": "/self-hosting/pro-key",
		"/guides/custom-media": "/media/custom-media",
		"/configuration": "/self-hosting/configuration",
		"/concepts/overview": "/concepts/how-ryot-works",
		"/guides/private-plugins": "/plugins/installing",
		"/migration/older": "/self-hosting/upgrading/older",
		"/guides/file-storage": "/self-hosting/file-storage",
		"/guides/authentication": "/self-hosting/authentication",
		"/concepts/history-correction": "/media/history-correction",
		...Object.fromEntries(
			providers.map((page) => [`/guides/${page}`, `/self-hosting/providers/${page}`]),
		),
		"/apps/media": "/media",
		"/apps/fitness": "/fitness",
		...Object.fromEntries(media.map((page) => [`/apps/media/${page}`, `/media/${page}`])),
		...Object.fromEntries(fitness.map((page) => [`/apps/fitness/${page}`, `/fitness/${page}`])),
		...Object.fromEntries(
			Object.entries(integrations).map(([from, to]) => [
				`/integrations/${from}`,
				`/integrations/${to}`,
			]),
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
				Header: "./src/components/Header.astro",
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
						"concepts/home",
						"concepts/sidebar",
						"concepts/views",
						"concepts/search",
						"concepts/adding-items",
						"concepts/calendar",
						"concepts/analytics",
						"concepts/preferences",
						"concepts/account-and-security",
						"concepts/reporting",
						"concepts/mobile-apps",
					],
				},
				{
					label: "Features",
					items: [
						"concepts/trackers",
						"concepts/apps",
						"concepts/collections",
						"concepts/sharing",
						"concepts/reminders",
						"concepts/notifications",
						"concepts/ryo",
						"concepts/mcp",
					],
				},
				section("Media", "media"),
				section("Fitness", "fitness"),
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
						{ label: "Agents", items: ["agents", "agents/execute"] },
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
				"changelog",
			],
		}),
	],
});
