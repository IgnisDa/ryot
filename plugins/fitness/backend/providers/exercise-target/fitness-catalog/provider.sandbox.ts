import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { exerciseTargetCatalog } from "../../../../shared/taxonomy";
import { getTaxonomyDetails, resolveTaxonomyEntry, searchTaxonomyCatalog } from "../../taxonomy";

export default defineProvider({
	entitySchema: "exercise-target",
	slug: "exercise-target.fitness-catalog",
	information: { source: "fitness-catalog" },
	name: catalogMessage("provider.exercise-target-fitness-catalog.name"),
	operations: {
		details: (input) => getTaxonomyDetails(input, exerciseTargetCatalog),
		search: (input) => searchTaxonomyCatalog(input, exerciseTargetCatalog),
		resolve: (input) => resolveTaxonomyEntry(input, exerciseTargetCatalog),
	},
});
