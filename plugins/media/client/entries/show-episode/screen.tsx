import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";

import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { showEpisodeRecipe } from "../../../shared/show-recipes";
import { createMediaEntityQuery } from "../../media/detail-queries";
import { openedEpisodePage } from "../../media/opened-child-page";
import { SHOW_EPISODE_RENDER } from "../../show/episodes";
import { showSchema } from "../show/screen";

export default openedEpisodePage({
	render: SHOW_EPISODE_RENDER,
	logger: mediaActivityProfiles.show,
	query: createMediaEntityQuery(showEpisodeRecipe, () => []),
	parent: {
		Screen: showSchema.Screen,
		artwork: { aspect: mediaSchemaAspects.show },
		entitySchemaSlug: EntitySchemaSlug.make("show"),
	},
});
