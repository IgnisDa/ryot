import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";

import { podcastEpisodeRecipe } from "../../../shared/podcast-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { mediaActivityLoggers } from "../../media/activity-log/loggers";
import { createMediaEntityQuery } from "../../media/detail-queries";
import { openedEpisodePage } from "../../media/opened-child-page";
import { PODCAST_EPISODE_RENDER } from "../../podcast/episodes";
import { podcastSchema } from "../podcast/screen";

export default openedEpisodePage({
	render: PODCAST_EPISODE_RENDER,
	logger: mediaActivityLoggers.podcast,
	query: createMediaEntityQuery(podcastEpisodeRecipe, () => []),
	parent: {
		Screen: podcastSchema.Screen,
		artwork: { aspect: mediaSchemaAspects.podcast },
		entitySchemaSlug: EntitySchemaSlug.make("podcast"),
	},
});
