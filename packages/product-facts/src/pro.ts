import { formattersFor } from "@ryot-io/i18n/formatters";

import { type DocsLink, integrations } from "./sources";

export type ProFeaturePart = string | DocsLink | { readonly control: string };

export type ProFeatureGroup = {
	readonly title: string;
	readonly features: readonly (readonly ProFeaturePart[])[];
};

const proIntegrations = integrations.filter((integration) => integration.pro);

const integrationList = formattersFor("en-US")
	.list({ type: "conjunction" })
	.formatToParts(proIntegrations.map((integration) => integration.name))
	.map(
		(part): ProFeaturePart =>
			proIntegrations.find((integration) => integration.name === part.value) ?? part.value,
	);

export const proFeatureGroups: readonly ProFeatureGroup[] = [
	{
		title: "Ryo and other apps",
		features: [
			["Chatting with ", { name: "Ryo", docsPath: "/concepts/ryo" }, ", the built-in assistant"],
			[
				"Connecting ",
				{ name: "AI apps", docsPath: "/concepts/mcp" },
				" you already use, such as Claude or ChatGPT",
			],
			[
				"Asking your own questions of your data from scripts, using ",
				{ name: "API keys", docsPath: "/self-hosting/authentication#api-keys" },
			],
		],
	},
	{
		title: "Shared pages",
		features: [
			[
				"Sharing multiple ",
				{ name: "pages", docsPath: "/concepts/sharing" },
				" and combining collections, reviews, workout templates and charts",
			],
			["Choosing which collections update automatically and setting an expiry date for each link"],
			["Publishing a profile and embedding pages on other websites"],
		],
	},
	{
		title: "Customizing",
		features: [
			[
				"Installing extra ",
				{ name: "plugins", docsPath: "/plugins/installing" },
				" and having ",
				{ name: "Ryo", docsPath: "/concepts/ryo#build-a-plugin-with-ryo" },
				" build them",
			],
			[
				{
					name: "Reordering a collection",
					docsPath: "/concepts/collections#reorder-a-collection-",
				},
			],
			[
				"Filtering a ",
				{ name: "view", docsPath: "/concepts/views#browse-a-view" },
				" by date, or by more than one rule at once",
			],
			[
				"Longer and custom date ranges in ",
				{ name: "Analytics", docsPath: "/concepts/analytics#choose-a-date-range" },
				", and saving a report with ",
				{ control: "Save image" },
			],
		],
	},
	{
		title: "Media",
		features: [
			["Tracking automatically from ", ...integrationList],
			["Recommendations based on a collection or on what you finished last"],
			["Notifications about things left in progress or on hold for a while"],
		],
	},
	{
		title: "Fitness",
		features: [
			["Creating and editing ", { name: "workout templates", docsPath: "/fitness/templates" }],
			["Adding notes to sets"],
			["Replacing an exercise with a different one in a workout or template"],
			["Adding images and videos to workouts and templates"],
			["Opening an exercise's past sessions from inside a workout"],
			["Workout summaries and measurement charts over more than the last 30 days"],
			["Turning on ", { control: "Ask before resting" }, " from inside a workout"],
		],
	},
];
