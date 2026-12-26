import { catalogMessage } from "../../../shared/messages.generated";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { videoGameGroupRecipes } from "../../../shared/video-game-group-recipes";
import { defineGroupMediaSchema } from "../../media/group-schema";
import { videoGameSchema } from "../video-game/screen";

export const videoGameGroupSchema = defineGroupMediaSchema({
	member: videoGameSchema,
	kind: "video_game_group",
	recipes: videoGameGroupRecipes,
	members: { unit: "game", verb: "play" },
	aspect: mediaSchemaAspects["video-game-group"],
	creditCopy: {
		people: catalogMessage("credits.people"),
		notice: catalogMessage("credits.notice"),
		companies: catalogMessage("credits.companies"),
	},
});

export default videoGameGroupSchema.page;
