import { bookGroupRecipes } from "../../../shared/book-group-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { defineGroupMediaSchema } from "../../media/group-schema";
import { bookSchema } from "../book/screen";

export const bookGroupSchema = defineGroupMediaSchema({
	member: bookSchema,
	kind: "book_group",
	recipes: bookGroupRecipes,
	members: { unit: "book", verb: "read" },
	aspect: mediaSchemaAspects["book-group"],
});

export default bookGroupSchema.page;
