import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";

import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { showEpisodeRecipe } from "../../../shared/show-recipes";
import { mediaActivityLoggers } from "../../media/activity-log/loggers";
import { createMediaEntityQuery } from "../../media/detail-queries";
import { openedEpisodePage } from "../../media/opened-child-page";
import { SHOW_EPISODE_RENDER } from "../../show/episodes";
import { showSchema } from "../show/screen";

export default openedEpisodePage({
	render: SHOW_EPISODE_RENDER,
	logger: mediaActivityLoggers.show,
	query: createMediaEntityQuery(showEpisodeRecipe, () => []),
	parent: {
		Screen: showSchema.Screen,
		artwork: { aspect: mediaSchemaAspects.show },
		entitySchemaSlug: EntitySchemaSlug.make("show"),
	},
});
