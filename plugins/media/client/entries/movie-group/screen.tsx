import { movieGroupRecipes } from "../../../shared/movie-group-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { defineGroupMediaSchema } from "../../media/group-schema";
import { movieSchema } from "../movie/screen";

export const movieGroupSchema = defineGroupMediaSchema({
	member: movieSchema,
	kind: "movie_group",
	recipes: movieGroupRecipes,
	aspect: mediaSchemaAspects["movie-group"],
	members: { unit: "movie", verb: "watch" },
});

export default movieGroupSchema.page;
