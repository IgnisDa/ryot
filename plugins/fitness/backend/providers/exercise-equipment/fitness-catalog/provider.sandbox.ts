import { defineProvider } from "@ryot-app/plugin-backend-sdk/provider";

import { catalogMessage } from "../../../../shared/messages.generated";
import { exerciseEquipmentCatalog } from "../../../../shared/taxonomy";
import { getTaxonomyDetails, resolveTaxonomyEntry, searchTaxonomyCatalog } from "../../taxonomy";

export default defineProvider({
	entitySchema: "exercise-equipment",
	slug: "exercise-equipment.fitness-catalog",
	information: { source: "fitness-catalog" },
	name: catalogMessage("provider.exercise-equipment-fitness-catalog.name"),
	operations: {
		details: (input) => getTaxonomyDetails(input, exerciseEquipmentCatalog),
		search: (input) => searchTaxonomyCatalog(input, exerciseEquipmentCatalog),
		resolve: (input) => resolveTaxonomyEntry(input, exerciseEquipmentCatalog),
	},
});
