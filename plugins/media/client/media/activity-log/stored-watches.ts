import { usePluginIdentity, useRyot, useRyotSchedule } from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { readAllPages, type Recipe } from "@ryot-io/plugin-kit/ryotql";
import { useState } from "react";

import { episodicWatchRecordsRecipe } from "../../../shared/episodic-watch-days";
import { PLUGIN_PACKAGE_ID } from "../../../shared/plugin-identity";

export type StoredWatch = Recipe.Success<
	ReturnType<typeof episodicWatchRecordsRecipe>
>["items"][number];

/** Reads what is stored about watching some episodes, once an action on them needs it. */
export const useStoredWatches = () => {
	const client = useRyot();
	const schedule = useRyotSchedule();
	const reference = usePluginIdentity(PLUGIN_PACKAGE_ID);
	const [status, setStatus] = useState<"idle" | "failed" | "reading">("idle");
	const read = (
		episodeEntityIds: readonly string[],
		onRead: (watches: readonly StoredWatch[]) => void,
	) => {
		setStatus("reading");
		schedule.run(
			readAllPages((after) =>
				client.data.query(
					episodicWatchRecordsRecipe({ reference }),
					{ episodeEntityIds },
					{ pages: { records: { after } } },
				),
			).pipe(
				Effect.match({
					onFailure: () => setStatus("failed"),
					onSuccess: ({ items }) => {
						setStatus("idle");
						onRead(items);
					},
				}),
			),
			() => {},
		);
	};
	return { read, status };
};
