import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";
import { numberValue } from "@ryot-io/plugin-backend-sdk/wire";

import { malMediaDetails, searchMal, translateMalMedia } from "../../../lib/vendors/myanimelist";

export const search = defineProviderOperation("search", (input, host) =>
	searchMal(host, input, { path: "manga" }),
);

export const details = defineProviderOperation("details", (input, host) =>
	malMediaDetails(
		host,
		input,
		"manga",
		"start_date,synopsis,genres,status,num_volumes,num_chapters,mean,nsfw,main_picture,recommendations,related_manga,related_anime",
		(payload) => {
			const volumesValue = numberValue(payload?.["num_volumes"]);
			return {
				chapters: numberValue(payload?.["num_chapters"]),
				volumes: volumesValue === null ? null : Math.max(0, Math.trunc(volumesValue)),
			};
		},
	),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	translateMalMedia(host, input, "manga"),
);
