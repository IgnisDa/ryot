import {
	createReportedQuery,
	createRyotBackgroundSubmission,
	createRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import type { Recipe } from "@ryot-io/plugin-kit/ryotql";
import { reportingArguments } from "@ryot-io/plugin-kit/ryotql";
import type {
	PluginIdentityReference,
	ReportingSelection,
	TimeZone,
} from "@ryot-io/plugin-kit/schema";

import { catalogMessage } from "../../shared/messages.generated";
import { shortVideosSetContract } from "../../shared/operation-contracts";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import {
	shortVideoAppsRecipe,
	shortVideoDaysRecipe,
	shortVideoTrendRecipe,
} from "../../shared/short-video-recipes";
import type { ShortVideosSetInput } from "../../shared/short-videos";

export type ShortVideoPeriod = {
	readonly timeZone: TimeZone;
	readonly selection: ReportingSelection;
};

export const shortVideoAppsQuery = createRyotQuery(({ client }) =>
	client.data.query(shortVideoAppsRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)), {}),
);

export const shortVideoDaysQuery = createRyotQuery<
	{ readonly dates?: readonly string[]; readonly after?: string | undefined },
	Recipe.Success<ReturnType<typeof shortVideoDaysRecipe>>
>(({ input, client }) =>
	client.data.query(
		shortVideoDaysRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)),
		{ dates: input.dates },
		{ pages: { days: { after: input.after } } },
	),
);

export const shortVideoTrendQuery = createReportedQuery<
	ShortVideoPeriod & {
		readonly app: string | undefined;
		readonly reference: PluginIdentityReference;
	},
	Recipe.Success<ReturnType<typeof shortVideoTrendRecipe>>
>(({ input, query, selection }) =>
	query(
		shortVideoTrendRecipe(input.reference),
		{ ...reportingArguments(selection), app: input.app },
		undefined,
		(data) => data,
	),
);

export const setShortVideosSubmission = createRyotBackgroundSubmission({
	input: ({ input }) => input.day,
	contract: shortVideosSetContract,
	label: ({ day }: { readonly day: ShortVideosSetInput }) =>
		catalogMessage("short-videos.logged", { app: day.app }),
});
