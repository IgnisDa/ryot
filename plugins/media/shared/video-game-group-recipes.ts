import { mediaCreditGroupRecipes } from "./group-recipes";
import { videoGameRecipes } from "./video-game-recipes";

export const videoGameGroupRecipes = mediaCreditGroupRecipes({
	alias: "videoGameGroup",
	slug: "video-game-group",
	member: videoGameRecipes,
});
