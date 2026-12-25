import { AssetArtWell, useDisplayText, useUserPreferences } from "@ryot-io/plugin-client-sdk/react";
import { UTC } from "@ryot-io/plugin-kit/schema";
import { Button, DetailHeader, MenuButton, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { fieldSyncState, isTitleProvisional, SyncPip } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import { type RefObject, useRef } from "react";

import { useMediaEditItem } from "../entity-editor/edit-action";
import { useMediaCopy, useMediaMessages } from "../messages";
import { MediaDetailModal } from "./detail-modal";
import { mediaAspectClass } from "./entity-presentation";
import { MediaEpisodeCreditsSection } from "./episode-credits";
import { useEpisodeMark } from "./episode-mark";
import type { MediaEpisodeLog, MediaEpisodeRender } from "./episodes";
import {
	type MediaEpisode,
	mediaEpisodeMetadataParts,
	mediaEpisodeStateLabel,
	mediaEpisodeSynopsis,
} from "./episodes-state";
import { useMediaChildGallery } from "./image-gallery";
import { useMediaCopies } from "./ownership";
import { MediaDescription, MediaExternalLink } from "./primitives";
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
	const mark = useEpisodeMark({
		episode,
		compact,
		log: props.log,
		triggerRef: props.triggerRef,
		code: render.originLabel(episode),
	});
	const asset = episode.image ?? undefined;
	const synopsis = mediaEpisodeSynopsis(episode);
	const state = mediaEpisodeStateLabel(copy, episode, render.stateLabels);
	const timeZone = useUserPreferences().data?.timeZone ?? UTC;
	const metadata = mediaEpisodeMetadataParts(copy, episode, timeZone);
	const airingSource = episode.airingSourceUrl?.startsWith("https://www.tvmaze.com/episodes/")
		? episode.airingSourceUrl
		: undefined;
	const refresh = useMediaProviderRefresh(episode);
	const menuRef = useRef<null | HTMLButtonElement>(null);
	const copies = useMediaCopies({
		compact,
		triggerRef: menuRef,
		entityId: episode.id,
		entityName: episode.name,
		entitySchemaSlug: render.entitySchemaSlug,
	});
	const edit = useMediaEditItem({
		entityId: episode.id,
		isCustom: props.editable,
		label: text("episode.edit"),
		entitySchemaSlug: render.entitySchemaSlug,
	});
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
						<MediaEpisodeActions
							mark={mark}
							onLog={props.onLog}
							verb={props.log.logger.copy.verb}
						/>
						<Button variant="secondary" onClick={props.onReview}>
							<AppIcon name="star" />
							{text("review.rate-or-review")}
						</Button>
						{images.button}
						<MenuButton
							triggerRef={menuRef}
							label={text("episode.more-actions")}
							items={[
								...(mark.done && !mark.busy ? [mark.edit, mark.again] : []),
								copies.item,
								...(edit === undefined ? [] : [edit]),
								reminders.item,
								...(refresh.item === undefined ? [] : [refresh.item]),
							]}
						/>
						{reminders.error}
						{refresh.error}
					</>
				}
			/>
			{synopsis === undefined ? null : (
				<div className="mx-auto mt-6 max-w-4xl">
					<MediaDescription text={synopsis} />
				</div>
			)}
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
			{copies.dialogs}
			{images.gallery}
		</MediaDetailModal>
	);
}

function MediaEpisodeActions(props: {
	readonly onLog: () => void;
	readonly mark: ReturnType<typeof useEpisodeMark>;
	readonly verb: MediaEpisodeLog["logger"]["copy"]["verb"];
}) {
	const { mark, verb } = props;
	const text = useMediaMessages();
	if (mark.upcoming && !mark.done) {
		return null;
	}
	return (
		<div className="flex flex-col items-start gap-2">
			<div className="flex flex-wrap gap-2">
				{mark.done ? (
					<Button variant="secondary" disabled={mark.busy} onClick={mark.unmark}>
						{text("episode.unmark", { verb })}
					</Button>
				) : (
					<Button onClick={mark.mark} disabled={mark.busy}>
						<AppIcon name="check" />
						{text("episode.mark", { verb })}
					</Button>
				)}
				<Button variant="secondary" onClick={props.onLog}>
					{text("episode.log-with-details")}
				</Button>
			</div>
			{mark.failure === undefined ? null : (
				<StatusMessage tone="error">{mark.failure}</StatusMessage>
			)}
			{mark.overlay}
		</div>
	);
}
