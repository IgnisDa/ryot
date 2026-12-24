import {
	AssetArtWell,
	useDisplayText,
	useRyotSchedule,
	useUserPreferences,
} from "@ryot-io/plugin-client-sdk/react";
import { localDateOf, UTC } from "@ryot-io/plugin-kit/schema";
import { Button, DetailHeader, MenuButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { fieldSyncState, isTitleProvisional, SyncPip } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import type { RefObject } from "react";

import { catalogMessage } from "../../shared/messages.generated";
import { MediaEntityEditAction } from "../entity-editor/edit-action";
import { useMediaCopy, useMediaMessages } from "../messages";
import { useQuickLog } from "./activity-log/quick-log";
import { MediaDetailModal } from "./detail-modal";
import { mediaAspectClass } from "./entity-presentation";
import { MediaEpisodeCreditsSection } from "./episode-credits";
import type { MediaEpisodeLog, MediaEpisodeRender } from "./episodes";
import {
	type MediaEpisode,
	mediaEpisodeMetadataParts,
	mediaEpisodeStateLabel,
	mediaEpisodeSynopsis,
} from "./episodes-state";
import { useMediaChildGallery } from "./image-gallery";
import { MediaOwnershipControl } from "./ownership";
import { MediaExternalLink, MediaMarkdown } from "./primitives";
import { useMediaProviderRefresh } from "./provider-refresh";
import { useMediaReminders } from "./reminders";

export function MediaEpisodeDetails<Episode extends MediaEpisode>(props: {
	readonly episode: Episode;
	readonly compact: boolean;
	readonly editable: boolean;
	readonly onLog: () => void;
	readonly safeAreaTop: number;
	readonly onClose: () => void;
	readonly onReview: () => void;
	readonly log: MediaEpisodeLog;
	readonly render: MediaEpisodeRender<Episode>;
	readonly triggerRef: RefObject<null | HTMLButtonElement>;
}) {
	const { render, episode, compact } = props;
	const copy = useMediaCopy();
	const { text } = copy;
	const displayText = useDisplayText();
	const reminders = useMediaReminders({
		entityId: episode.id,
		parentEntityId: props.log.parentEntityId,
	});
	const asset = episode.image ?? undefined;
	const synopsis = mediaEpisodeSynopsis(episode);
	const stateMessage = mediaEpisodeStateLabel(episode.state, render.stateLabels);
	const state = stateMessage === undefined ? undefined : copy.local(stateMessage);
	const timeZone = useUserPreferences().data?.timeZone ?? UTC;
	const metadata = mediaEpisodeMetadataParts(copy, episode, timeZone);
	const airingSource = episode.airingSourceUrl?.startsWith("https://www.tvmaze.com/episodes/")
		? episode.airingSourceUrl
		: undefined;
	const refresh = useMediaProviderRefresh(episode);
	const images = useMediaChildGallery({ compact, entity: episode, safeAreaTop: props.safeAreaTop });
	const artwork = images.artwork(
		<AssetArtWell
			asset={asset}
			fit="contain"
			monogram={episode.name}
			state={fieldSyncState(asset, episode)}
			className={clsx(
				"w-full overflow-hidden rounded-sm bg-bg",
				mediaAspectClass(render.aspect),
				compact && render.aspect === "square" && "mx-auto max-w-80",
			)}
		/>,
		"block w-full",
	);
	return (
		<MediaDetailModal
			compact={compact}
			onClose={props.onClose}
			triggerRef={props.triggerRef}
			safeAreaTop={props.safeAreaTop}
			label={displayText(episode.name)}
			closeLabel={text("episode.close")}
			title={copy.local(render.originLabel(episode))}
		>
			{compact ? <div className="mx-auto mb-4 w-full max-w-4xl">{artwork}</div> : null}
			<DetailHeader
				headingLevel={2}
				compact={compact}
				className="mx-auto max-w-4xl"
				media={compact ? undefined : artwork}
				title={
					<>
						{episode.name}
						{isTitleProvisional(episode) && <SyncPip className="ml-2" reason="translating" />}
					</>
				}
				status={
					state === undefined ? undefined : (
						<span
							className={clsx(
								"flex items-center gap-1 text-label font-medium",
								episode.state === "complete" ? "text-brand-text" : "text-text-muted",
							)}
						>
							<AppIcon name={episode.state === "complete" ? "circle-check" : "play"} />
							{state}
						</span>
					)
				}
				meta={
					metadata.length === 0 && airingSource === undefined ? undefined : (
						<>
							{metadata.map((part) => (
								<span key={part} className="tabular-nums">
									{part}
								</span>
							))}
							{airingSource === undefined ? null : (
								<MediaExternalLink href={airingSource} label={text("episode.airing-source")} />
							)}
						</>
					)
				}
				actions={
					<>
						<MediaEpisodeActions log={props.log} episode={episode} onLog={props.onLog} />
						<MediaOwnershipControl
							owned={null}
							compact={compact}
							entityId={episode.id}
							entityName={episode.name}
						/>
						<Button variant="secondary" onClick={props.onReview}>
							<AppIcon name="star" />
							{text("review.button")}
						</Button>
						{images.button}
						{props.editable ? (
							<MediaEntityEditAction
								isCustom
								entityId={episode.id}
								label={text("episode.edit")}
								entitySchemaSlug={render.entitySchemaSlug}
							/>
						) : null}
						<MenuButton
							label={text("episode.more-actions")}
							items={[reminders.item, ...(refresh.item === undefined ? [] : [refresh.item])]}
						/>
						{reminders.error}
						{refresh.error}
					</>
				}
			>
				{synopsis === undefined ? null : (
					<div className="text-body text-text-muted">
						<MediaMarkdown text={synopsis} />
					</div>
				)}
			</DetailHeader>
			{render.credits === undefined ||
			episode.relatedPopulationStatus.availability === "none" ? null : (
				<div className="mx-auto mt-8 max-w-4xl">
					<MediaEpisodeCreditsSection
						episode={episode}
						compact={compact}
						credits={render.credits}
						safeAreaTop={props.safeAreaTop}
					/>
				</div>
			)}
			{images.gallery}
		</MediaDetailModal>
	);
}

function MediaEpisodeActions(props: {
	readonly onLog: () => void;
	readonly log: MediaEpisodeLog;
	readonly episode: MediaEpisode;
}) {
	const { log, episode } = props;
	const text = useMediaMessages();
	const schedule = useRyotSchedule();
	const { locked, log: mark } = useQuickLog(log.parentEntityId);
	const timeZone = useUserPreferences().data?.timeZone ?? UTC;
	const now = schedule.now();
	const upcoming = episode.airingAt
		? Date.parse(episode.airingAt) > now
		: episode.publishDate !== null && episode.publishDate > localDateOf(now, timeZone);
	if (upcoming) {
		return null;
	}
	const { verb } = log.logger.copy;
	return (
		<div className="flex flex-col items-start gap-2">
			<div className="flex flex-wrap gap-2">
				<Button
					disabled={locked}
					onClick={() =>
						mark.submit({
							label: catalogMessage("episode.marked", { verb, name: episode.name }),
							entry: {
								kind: "episodes",
								when: { kind: "now" },
								episodeEntityIds: [episode.id],
								parentEntityId: log.parentEntityId,
							},
						})
					}
				>
					{mark.isSending ? text("common.status.saving") : text("episode.mark", { verb })}
				</Button>
				<Button variant="secondary" onClick={props.onLog}>
					{text("episode.log-with-details")}
				</Button>
			</div>
			{mark.error === null ? null : (
				<StatusMessage tone="error">{text("log.save-failed")}</StatusMessage>
			)}
		</div>
	);
}
