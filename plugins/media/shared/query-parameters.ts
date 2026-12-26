import { MAX_PAGE_ROWS, parameters } from "@ryot-io/plugin-kit/ryotql";

import { catalogMessage } from "./messages.generated";

export const mediaEntityParameters = parameters({
	fields: {
		entityId: {
			type: "string",
			validation: { required: true },
			description: "Media entity to read",
			label: catalogMessage("query-parameter.title"),
		},
	},
});

export const mediaDetailLimits = {
	groupLimit: 20,
	eventLimit: 60,
	groupsLimit: 10,
	peopleLimit: 12,
	companyLimit: 6,
	creditLimit: 12,
	collectionLimit: 6,
	coverageLimit: 100,
	parentEventLimit: 60,
	episodeEventLimit: 100,
	recommendationLimit: 12,
	collectionEventLimit: 60,
	episodeProgressLimit: 100,
	watchDayLimit: MAX_PAGE_ROWS,
} as const;

export const mediaGroupParameters = parameters({
	fields: {
		groupId: {
			type: "string",
			validation: { required: true },
			label: catalogMessage("query-parameter.group"),
			description: "Group whose member titles to read",
		},
	},
});
export const mediaEpisodeParameters = parameters({
	fields: {
		containerId: {
			type: "string",
			validation: { required: true },
			label: catalogMessage("query-parameter.parent"),
			description: "Season or podcast whose episodes to read",
		},
	},
});
