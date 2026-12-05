import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { withProviderArtwork } from "../../../lib/provider-artwork";
import { details, resolve, search } from "./shared";

export default defineProvider({
	entitySchema: "book",
	slug: "book.google-books",
	information: { source: "google-books" },
	name: catalogMessage("provider.google-books.name"),
	operations: { search, resolve, details: withProviderArtwork(details) },
	searchOptionsSchema: {
		unknownKeys: "strict",
		fields: {
			passRawQuery: {
				type: "boolean",
				label: { key: "property.pass-raw-query" },
				hint: { key: "property.pass-raw-query-hint" },
				description: "Pass the query to Google Books without adding a title qualifier",
			},
		},
	},
});
