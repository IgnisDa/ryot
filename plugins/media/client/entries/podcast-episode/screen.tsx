import { EntitySchemaSlug } from "@ryot-io/plugin-kit/schema";

import { mediaActivityProfiles } from "../../../shared/media-activity-profiles";
import { podcastEpisodeRecipe } from "../../../shared/podcast-recipes";
import { mediaSchemaAspects } from "../../../shared/schema-aspects";
import { createMediaEntityQuery } from "../../media/detail-queries";
import { openedEpisodePage } from "../../media/opened-child-page";
import { PODCAST_EPISODE_RENDER } from "../../podcast/episodes";
import { podcastSchema } from "../podcast/screen";

export default openedEpisodePage({
	render: PODCAST_EPISODE_RENDER,
	logger: mediaActivityProfiles.podcast,
	query: createMediaEntityQuery(podcastEpisodeRecipe, () => []),
	parent: {
		Screen: podcastSchema.Screen,
		artwork: { aspect: mediaSchemaAspects.podcast },
		entitySchemaSlug: EntitySchemaSlug.make("podcast"),
	},
});
