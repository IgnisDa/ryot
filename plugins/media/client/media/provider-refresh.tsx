import {
	useFormatters,
	usePageRefreshRequest,
	useRyotSchedule,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { MenuItem } from "@ryot-io/plugin-ui-sdk";
import { useEffect } from "react";

import type { EntitySyncFields } from "../../shared/entity-selections";
import { useMediaMessages } from "../messages";
import { useMediaEnrichment } from "./enrichment";

const active = (state: string) => state === "queued" || state === "running" || state === "retrying";

/** Refreshing a title's details as a menu item; while a refresh runs the page polls for its result. */
export function useMediaProviderRefresh(
	media: EntitySyncFields & { readonly id: string; readonly providerCheckedAt?: null | string },
) {
	const formatters = useFormatters();
	const text = useMediaMessages();
	const refresh = useMediaEnrichment(media.id, "population", "refresh");
	const schedule = useRyotSchedule();
	const refreshPage = usePageRefreshRequest();
	const busy = active(media.relatedPopulationStatus.state) || active(media.populationStatus.state);
	useEffect(() => {
		if (!busy && !active(media.translationStatus.state)) {
			return undefined;
		}
		return schedule.run(
			Effect.forever(Effect.andThen(Effect.sleep("5 seconds"), Effect.sync(refreshPage))),
			() => undefined,
		);
	}, [busy, media.translationStatus.state, refreshPage, schedule]);
	if (media.relatedPopulationStatus.availability === "none") {
		return { error: null, item: undefined };
	}
	const item: MenuItem = {
		key: "refresh",
		onSelect: refresh.submit,
		disabled: busy || refresh.isPending,
		label: busy ? text("refresh.running") : text("refresh.idle-label"),
		...(media.providerCheckedAt === null || media.providerCheckedAt === undefined
			? {}
			: {
					title: text("refresh.last-checked", {
						time: formatters
							.dateTime({ timeStyle: "short", dateStyle: "medium" })
							.format(new Date(media.providerCheckedAt)),
					}),
				}),
	};
	return {
		item,
		error: refresh.error ? (
			<span role="alert" className="text-xs text-danger">
				{text("refresh.failed")}
			</span>
		) : null,
	};
}
