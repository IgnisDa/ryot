import {
	useBackgroundSubmission,
	useRyotSchedule,
	useUserPreferences,
} from "@ryot-io/plugin-client-sdk/react";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { localDateOf, type TimeZone, UTC } from "@ryot-io/plugin-kit/schema";
import {
	CheckButton,
	MenuButton,
	type MenuItem,
	SettleOnDone,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { type RefObject, useRef, useState } from "react";

import { progressReachesTotal } from "../../shared/consumption";
import { catalogMessage } from "../../shared/messages.generated";
import { useMediaCopy } from "../messages";
import { MediaActivityEditSheet } from "./activity-log/edit-sheet";
import {
	deleteActivitySubmission,
	isSubmitting,
	logActivitySubmission,
} from "./activity-log/queries";
import { type StoredWatch, useStoredWatches } from "./activity-log/stored-watches";
import { DeleteRecords } from "./activity-row-menu";
import type { MediaEpisodeLog } from "./episodes";
import type { MediaEpisode } from "./episodes-state";

type EpisodeOverlay =
	| { readonly kind: "edit"; readonly watch: StoredWatch }
	| {
			readonly kind: "unmark";
			readonly label: LocalMessage;
			readonly watches: readonly StoredWatch[];
	  };

const isUpcoming = (episode: MediaEpisode, now: number, timeZone: TimeZone) =>
	episode.airingAt
		? Date.parse(episode.airingAt) > now
		: episode.publishDate !== null && episode.publishDate > localDateOf(now, timeZone);

/** Marking one episode, and changing or removing what marking it stored. */
export const useEpisodeMark = (props: {
	/** Names the episode in its messages, such as "S2 · E3". */
	readonly code: LocalMessage;
	readonly log: MediaEpisodeLog;
	readonly episode: MediaEpisode;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) => {
	const { log, episode } = props;
	const { verb } = log.logger;
	const { text } = useMediaCopy();
	const schedule = useRyotSchedule();
	const stored = useStoredWatches();
	const saving = useBackgroundSubmission(logActivitySubmission);
	const removing = useBackgroundSubmission(deleteActivitySubmission);
	const [overlay, setOverlay] = useState<EpisodeOverlay>();
	const timeZone = useUserPreferences().data?.timeZone ?? UTC;
	const close = () => setOverlay(undefined);
	const mark = () =>
		saving.submit({
			label: catalogMessage("log.quick.episode-text", { verb, code: props.code }),
			entry: {
				kind: "episodes",
				when: { kind: "now" },
				episodeEntityIds: [episode.id],
				parentEntityId: log.parentEntityId,
			},
		});
	const unmark = () =>
		stored.read([episode.id], (records) => {
			const watches = records.filter(
				({ properties, eventSchemaSlug }) =>
					eventSchemaSlug === "complete" || progressReachesTotal(properties),
			);
			const label = catalogMessage("episode.unmarked", { verb, code: props.code });
			if (watches.filter(({ eventSchemaSlug }) => eventSchemaSlug === "complete").length > 1) {
				setOverlay({ label, watches, kind: "unmark" });
			} else if (watches.length > 0) {
				removing.submit({ label, withReviews: false, eventIds: watches.map(({ id }) => id) });
			}
		});
	const edit = () =>
		stored.read([episode.id], (watches) => {
			const watch = watches.find(({ eventSchemaSlug }) => eventSchemaSlug === "complete");
			setOverlay(watch === undefined ? undefined : { watch, kind: "edit" });
		});
	const busy =
		isSubmitting(saving.state) || isSubmitting(removing.state) || stored.status === "reading";
	const again: MenuItem = {
		key: "again",
		onSelect: mark,
		disabled: busy,
		label: text("episode.mark-again", { verb }),
	};
	const editing: MenuItem = {
		key: "edit",
		onSelect: edit,
		disabled: busy,
		label: text("episode.edit-date"),
	};
	return {
		busy,
		mark,
		again,
		unmark,
		edit: editing,
		upcoming: isUpcoming(episode, schedule.now(), timeZone),
		done: isSubmitting(removing.state)
			? false
			: episode.state === "complete" || isSubmitting(saving.state),
		failure:
			saving.error === null && removing.error === null && stored.status !== "failed"
				? undefined
				: text("log.save-failed"),
		overlay: (
			<>
				{overlay?.kind === "edit" ? (
					<MediaActivityEditSheet
						onClose={close}
						intent="episode"
						logger={log.logger}
						record={overlay.watch}
						entityId={log.parentEntityId}
						triggerRef={props.triggerRef}
					/>
				) : null}
				{overlay?.kind === "unmark" ? (
					<DeleteRecords
						onClose={close}
						label={overlay.label}
						events={overlay.watches}
						triggerRef={props.triggerRef}
					/>
				) : null}
			</>
		),
	};
};

/** The check beside an episode: it marks the episode, or once marked opens what can be changed. */
export function MediaEpisodeCheck(props: {
	readonly code: LocalMessage;
	readonly log: MediaEpisodeLog;
	readonly episode: MediaEpisode;
}) {
	const { log } = props;
	const copy = useMediaCopy();
	const { text } = copy;
	const { verb } = log.logger;
	const triggerRef = useRef<null | HTMLButtonElement>(null);
	const mark = useEpisodeMark({ ...props, triggerRef });
	const code = copy.local(props.code);
	if (mark.upcoming && !mark.done) {
		return null;
	}
	return (
		<div className="flex shrink-0 flex-col items-end">
			<SettleOnDone done={mark.done}>
				{mark.done && !mark.busy ? (
					<MenuButton
						label={text("episode.done-actions", { code, verb })}
						items={[
							mark.edit,
							mark.again,
							{ key: "unmark", onSelect: mark.unmark, label: text("episode.unmark", { verb }) },
						]}
						triggerElement={
							<CheckButton
								done
								ref={triggerRef}
								label={text("episode.done-actions", { code, verb })}
							/>
						}
					/>
				) : (
					<CheckButton
						done={mark.done}
						ref={triggerRef}
						onClick={mark.mark}
						disabled={mark.busy}
						label={text("log.submit.episode", { code, verb })}
					/>
				)}
			</SettleOnDone>
			{mark.failure === undefined ? null : (
				<StatusMessage tone="error" className="text-label">
					{mark.failure}
				</StatusMessage>
			)}
			{mark.overlay}
		</div>
	);
}
