import { type RefObject, useState } from "react";

import { catalogMessage } from "../../shared/messages.generated";
import type { ActivityLogSubmission } from "./activity-log/queries";
import { MediaActivityLogSheet } from "./activity-log/sheet";
import { MediaEpisodeDetails } from "./episode-details";
import type { MediaEpisodeLog, MediaEpisodeRender } from "./episodes";
import type { MediaEpisode } from "./episodes-state";
import { MediaReviewForm } from "./review";

/** One episode's sheet, and the log and review forms it leads to. */
export function MediaEpisodeOverlays<Episode extends MediaEpisode>(props: {
	readonly compact: boolean;
	readonly episode: Episode;
	readonly editable: boolean;
	readonly safeAreaTop: number;
	readonly onClose: () => void;
	readonly log: MediaEpisodeLog;
	readonly render: MediaEpisodeRender<Episode>;
	readonly logSubmission: ActivityLogSubmission;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const { render, episode, onClose, triggerRef } = props;
	const [overlay, setOverlay] = useState<"log" | "review" | "details">("details");
	if (overlay === "log") {
		return (
			<MediaActivityLogSheet
				onClose={onClose}
				triggerRef={triggerRef}
				compact={props.compact}
				log={props.logSubmission}
				logger={props.log.logger}
				entityId={props.log.parentEntityId}
				initialEpisode={render.activityEpisode(episode)}
			/>
		);
	}
	if (overlay === "review") {
		return (
			<MediaReviewForm
				onClose={onClose}
				entityId={episode.id}
				triggerRef={triggerRef}
				fixed={{
					entityId: episode.id,
					label: catalogMessage("activity.episode-name", {
						name: episode.name,
						origin: render.originLabel(episode),
					}),
				}}
			/>
		);
	}
	return (
		<MediaEpisodeDetails
			render={render}
			log={props.log}
			episode={episode}
			onClose={onClose}
			triggerRef={triggerRef}
			compact={props.compact}
			editable={props.editable}
			safeAreaTop={props.safeAreaTop}
			onLog={() => setOverlay("log")}
			onReview={() => setOverlay("review")}
		/>
	);
}
