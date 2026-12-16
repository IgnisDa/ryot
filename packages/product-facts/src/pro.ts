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
		title: "Assistant and automation",
		features: [
			["Chatting with ", { name: "Ryo", docsPath: "/concepts/ryo" }, ", the built-in assistant"],
			["Connecting AI apps over ", { name: "MCP", docsPath: "/concepts/mcp" }],
			[
				"Running custom queries with ",
				{ name: "API keys", docsPath: "/self-hosting/authentication#api-keys" },
			],
		],
	},
	{
		title: "Customizing",
		features: [
			[
				"Installing and updating ",
				{ name: "private plugins", docsPath: "/plugins/installing" },
				", and having ",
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
				" by date, and combining more than one filter rule",
			],
			[
				{ name: "Analytics", docsPath: "/concepts/analytics#choose-a-date-range" },
				" ranges other than the last 7 or 30 days and this or the previous week, and ",
				{ control: "Save image" },
			],
		],
	},
	{
		title: "Media",
		features: [
			["Integrations: ", ...integrationList],
			["Recommendations based on a collection or on what you finished last"],
			["Notifications when something has been in progress or on hold for a while without activity"],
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
