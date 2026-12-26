import { defineProviderOperation } from "@ryot-io/plugin-backend-sdk/provider";

import { positiveInt, positiveNumber } from "../../../lib/records";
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
		(payload) => ({
			volumes: positiveInt(payload?.["num_volumes"]),
			chapters: positiveNumber(payload?.["num_chapters"]),
		}),
	),
);

export const translate = defineProviderOperation("translate", (input, host) =>
	translateMalMedia(host, input, "manga"),
);
