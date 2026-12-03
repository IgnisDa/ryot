import { timezoneUploadInputSchema } from "@ryot-app/plugin-kit/import-inputs";

import { catalogMessage } from "../../shared/messages.generated";

const importDocs = (page: string) => ({ docsUrl: `https://docs.ryot.io/importing/${page}.html` });

const timezoneText = {
	label: catalogMessage("property.timezone"),
	hint: catalogMessage("property.timezone-hint"),
};

/** The import sources the fitness import workflow runs, each selecting its parser. */
export const fitnessImportSources = (
	[
		{
			slug: "hevy",
			exportHelp: importDocs("hevy"),
			name: catalogMessage("import-source.hevy.name"),
			description: catalogMessage("import-source.hevy.description"),
			inputSchema: timezoneUploadInputSchema(
				{
					allowedFileExtensions: ["csv"],
					description: "Hevy workout export CSV",
					label: catalogMessage("property.hevy-export"),
					hint: catalogMessage("property.hevy-export-hint"),
				},
				timezoneText,
			),
		},
		{
			slug: "strong_app",
			exportHelp: importDocs("strong-app"),
			name: catalogMessage("import-source.strong-app.name"),
			description: catalogMessage("import-source.strong-app.description"),
			inputSchema: timezoneUploadInputSchema(
				{
					allowedFileExtensions: ["csv"],
					description: "Strong App workout export CSV",
					label: catalogMessage("property.strong-app-export"),
					hint: catalogMessage("property.strong-app-export-hint"),
				},
				timezoneText,
			),
		},
		{
			slug: "open_scale",
			exportHelp: importDocs("open-scale"),
			name: catalogMessage("import-source.open-scale.name"),
			description: catalogMessage("import-source.open-scale.description"),
			inputSchema: timezoneUploadInputSchema(
				{
					allowedFileExtensions: ["csv"],
					description: "OpenScale measurements export CSV",
					label: catalogMessage("property.openscale-export"),
					hint: catalogMessage("property.openscale-export-hint"),
				},
				timezoneText,
			),
		},
	] as const
).map((source) =>
	Object.assign({}, source, {
		plan: {
			selections: {
				"source-parser": {
					value: {
						hevy: "import.hevy",
						strong_app: "import.strong-app",
						open_scale: "import.open-scale",
					}[source.slug],
				},
			},
		},
	}),
);
