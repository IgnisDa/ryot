import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, related, search } from "./shared";

export default defineProvider({
	slug: "comic-book-group.metron",
	entitySchema: "comic-book-group",
	information: { source: "metron" },
	name: catalogMessage("provider.metron.name"),
	operations: { search, related, details: withProviderArtwork(details) },
	searchOptionsSchema: {
		unknownKeys: "strict",
		fields: {
			format: {
				type: "enum",
				label: { key: "property.format" },
				hint: { key: "property.format-hint" },
				description: "Only series published in this format",
				choices: {
					kind: "static",
					values: [
						{ value: "single-issue", label: { key: "choice.single-issue" } },
						{ value: "one-shot", label: { key: "choice.one-shot" } },
						{ value: "annual-series", label: { key: "choice.annual-series" } },
						{ value: "limited-series", label: { key: "choice.limited-series" } },
						{ value: "trade-paperback", label: { key: "choice.trade-paperback" } },
						{ value: "hardcover", label: { key: "choice.hardcover" } },
						{ value: "graphic-novel", label: { key: "choice.graphic-novel" } },
						{ value: "omnibus", label: { key: "choice.omnibus" } },
						{ value: "digital-chapters", label: { key: "choice.digital-chapters" } },
					],
				},
			},
		},
	},
});
