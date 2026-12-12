import { mediaCreditGroupRecipes } from "./group-recipes";
import { musicRecipes } from "./music-recipes";

export const musicGroupRecipes = mediaCreditGroupRecipes({
	slug: "music-group",
	alias: "musicGroup",
	member: musicRecipes,
});
