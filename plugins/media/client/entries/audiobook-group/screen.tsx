import { audiobookGroupRecipes } from "../../../shared/audiobook-group-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { defineGroupMediaSchema } from "../../media/group-schema";
import { audiobookSchema } from "../audiobook/screen";

export const audiobookGroupSchema = defineGroupMediaSchema({
	member: audiobookSchema,
	kind: "audiobook_group",
	recipes: audiobookGroupRecipes,
	aspect: mediaSchemaAspects["audiobook-group"],
	members: { verb: "listen", unit: "audiobook" },
});

export default audiobookGroupSchema.page;
