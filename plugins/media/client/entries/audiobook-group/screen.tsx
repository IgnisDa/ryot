import { audiobookGroupRecipes } from "../../../shared/audiobook-group-recipes";
import { defineGroupMediaSchema } from "../../media/group-schema";
import { mediaSchemaAspects } from "../../schema-aspects";
import { audiobookSchema } from "../audiobook/screen";

export const audiobookGroupSchema = defineGroupMediaSchema({
	member: audiobookSchema,
	kind: "audiobook_group",
	recipes: audiobookGroupRecipes,
	aspect: mediaSchemaAspects["audiobook-group"],
	members: { verb: "listen", unit: "audiobook" },
});

export default audiobookGroupSchema.page;
