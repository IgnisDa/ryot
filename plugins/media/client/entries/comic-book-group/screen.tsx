import { comicBookGroupRecipes } from "../../../shared/comic-book-group-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { defineGroupMediaSchema } from "../../media/group-schema";
import { comicBookSchema } from "../comic-book/screen";

export const comicBookGroupSchema = defineGroupMediaSchema({
	member: comicBookSchema,
	kind: "comic_book_group",
	recipes: comicBookGroupRecipes,
	members: { verb: "read", unit: "issue" },
	aspect: mediaSchemaAspects["comic-book-group"],
});

export default comicBookGroupSchema.page;
