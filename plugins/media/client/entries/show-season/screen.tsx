import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";

import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { showOfSeasonRecipe } from "../../../shared/show-recipes";
import { createMediaEntityQuery } from "../../media/detail-queries";
import { openedChildPage } from "../../media/opened-child-page";
import { showSchema } from "../show/screen";

export default openedChildPage({
	query: createMediaEntityQuery(showOfSeasonRecipe, () => []),
	parent: {
		Screen: showSchema.Screen,
		artwork: { aspect: mediaSchemaAspects.show },
		entitySchemaSlug: EntitySchemaSlug.make("show"),
	},
});
