import type { EntitySettleReason } from "@ryot-io/plugin-client-sdk";
import {
	AssetArtWell,
	type Text,
	useAssetUrl,
	useDisplayText,
} from "@ryot-io/plugin-client-sdk/react";
import { Badge, Button, DetailHeader, ProgressBar, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { markdownPlainText } from "@ryot-io/plugin-ui-sdk/markdown";
import {
	fieldSyncState,
	isTitleProvisional,
	SettleHighlight,
	TranslationChip,
} from "@ryot-io/plugin-ui-sdk/sync";
import { ImageTintOverlay, useImageTint } from "@ryot-io/plugin-ui-sdk/tint";
import clsx from "clsx";
import { useState } from "react";

import { isMediaMonitorable } from "../../shared/media-schema-slugs";
import { MediaEntityEditAction } from "../entity-editor/edit-action";
import { useMediaMessages } from "../messages";
import { MediaLogActivityButton } from "./activity-log/button";
import { MediaCollectionsControl } from "./collections";
import { mediaArtworkClass } from "./entity-presentation";
import { useMediaMonitoring } from "./monitoring";
import { MediaOwnershipControl } from "./ownership";
import { MediaExternalLink, MediaFactRow, MediaMarkdown } from "./primitives";
import { useMediaProviderRefresh } from "./provider-refresh";
import { MediaReviewButton } from "./review";
import {
	awaitsLocalizedArtwork,
	type MediaEntitySummaryValue,
	type MediaStatusRailConfig,
	type MediaSummaryArtwork,
	mediaSummaryArtworkAsset,
	type MediaSummaryHeaderDetail,
} from "./summary-state";
import { MediaUserDataControl } from "./user-data";

type MediaSummaryHeaderProps = {
	readonly compact: boolean;
	readonly artwork: MediaSummaryArtwork;
	readonly media: MediaEntitySummaryValue;
	readonly detail: MediaSummaryHeaderDetail;
	readonly settled: undefined | EntitySettleReason;
};

export function MediaSummarySkeleton(props: { readonly title: Text; readonly compact: boolean }) {
	const lines = (
		<div className="grid min-w-0 flex-1 content-start gap-3">
			<Skeleton className={clsx("h-9", props.compact ? "w-4/5" : "w-2/3")} />
			<Skeleton className="h-4 w-1/2" />
			<Skeleton className="h-4 w-full max-w-xl" />
			<Skeleton className="h-4 w-5/6 max-w-lg" />
			<div className="flex gap-2 pt-1">
				<Skeleton className="h-9 w-32" />
				<Skeleton className="h-9 w-28" />
			</div>
		</div>
	);
	return (
		<div role="status" className={clsx("flex gap-8", props.compact && "flex-col gap-5")}>
			<span className="sr-only">{props.title}</span>
			<Skeleton
				className={clsx("shrink-0 rounded-lg", props.compact ? "h-42 w-28" : "h-72 w-48")}
			/>
			{lines}
		</div>
	);
}

export function MediaSummaryHeader(props: MediaSummaryHeaderProps) {
	const { media, detail, compact, artwork } = props;
	const poster = mediaSummaryArtworkAsset(media);
	const { onLoad, gradientStops } = useImageTint(useAssetUrl(poster));
	const art = (
		<AssetArtWell
			asset={poster}
			onLoad={onLoad}
			loading="eager"
			fit={artwork.fit}
			monogram={media.name}
			state={awaitsLocalizedArtwork(media) ? "pending" : fieldSyncState(poster, media)}
			className={clsx(
				"shadow-card",
				mediaArtworkClass({ compact, layout: "grid", aspect: artwork.aspect }),
			)}
			srcSet={
				poster?.type === "remote" && poster.thumbnailUrl !== undefined
					? `${poster.thumbnailUrl} 1x, ${poster.url} 2x`
					: undefined
			}
		/>
	);
	const inlineFacts = detail.facts.filter((fact) => fact.inline === true);
	const labelledFacts = detail.facts.filter((fact) => fact.inline !== true);
	const meta = [
		...(detail.identityDetail === undefined
			? []
			: [{ key: "identity", value: detail.identityDetail }]),
		...inlineFacts.map((fact) => ({ key: fact.label, value: `${fact.value}${fact.suffix ?? ""}` })),
	];
	const { status } = detail.rail;
	const text = useMediaMessages();
	const display = useDisplayText();
	return (
		<div
			className={clsx(
				"relative isolate",
				compact ? "-mx-4 -mt-4 px-4 pt-4 pb-1" : "-mx-8 -mt-8 px-8 pt-8 pb-2",
			)}
		>
			<div className="absolute inset-0 -z-10 overflow-hidden">
				<ImageTintOverlay direction="vertical" gradientStops={gradientStops} />
			</div>
			<SettleHighlight reason={props.settled} className="rounded-lg">
				<DetailHeader
					media={art}
					compact={compact}
					title={media.name}
					status={status === undefined ? undefined : <MediaStatus status={status} />}
					actions={
						<MediaActions media={media} key={media.id} compact={compact} config={detail.rail} />
					}
					meta={
						meta.length === 0
							? undefined
							: meta.map((part) => (
									<span key={part.key} className="tabular-nums">
										{part.value}
									</span>
								))
					}
				>
					{detail.chips.length === 0 ? null : (
						<div className="flex flex-wrap gap-1.5">
							{detail.chips.map((chip) => (
								<Badge key={chip} variant="neutral">
									{chip}
								</Badge>
							))}
						</div>
					)}
					{labelledFacts.length === 0 ? null : (
						<MediaFactRow compact={compact} facts={labelledFacts} />
					)}
					{detail.links.length > 0 ? (
						<div className="flex flex-wrap gap-x-4 gap-y-2">
							{detail.links.map((link) => (
								<MediaExternalLink key={link.href} href={link.href} label={link.label} />
							))}
						</div>
					) : null}
					{detail.links.length === 0 && media.providerName !== null ? (
						<p className="text-label text-text-muted">
							{text("source.details-from", { provider: display(media.providerName) })}
						</p>
					) : null}
					{media.description === null ? null : <MediaDescription text={media.description} />}
					{isTitleProvisional(media) && (
						<div className="flex items-start">
							<TranslationChip icon={<AppIcon size="xs" name="globe" />} />
						</div>
					)}
				</DetailHeader>
			</SettleHighlight>
		</div>
	);
}

function MediaDescription(props: { readonly text: string }) {
	const text = useMediaMessages();
	const [isExpanded, setIsExpanded] = useState(false);
	return (
		<div className="flex max-w-[62ch] flex-col gap-1">
			{isExpanded ? (
				<div className="text-body text-text-muted">
					<MediaMarkdown text={props.text} />
				</div>
			) : (
				<p className="line-clamp-3 text-body text-text-muted">{markdownPlainText(props.text)}</p>
			)}
			<div className="flex items-start">
				<Button variant="linkPlain" onClick={() => setIsExpanded(!isExpanded)}>
					{isExpanded ? text("summary.less") : text("summary.more")}
				</Button>
			</div>
		</div>
	);
}

function MediaStatus(props: { readonly status: NonNullable<MediaStatusRailConfig["status"]> }) {
	const { status } = props;
	const text = useMediaMessages();
	return (
		<>
			<Badge variant={status.tone}>{status.label}</Badge>
			{status.progress === undefined ? null : (
				<>
					<ProgressBar
						max={100}
						tone="success"
						className="w-16"
						value={status.progress.percent}
						label={text("primitives.progress")}
					/>
					<span className="text-label text-text-muted tabular-nums">
						{text("activity.figure-percent", {
							percent: Math.round(status.progress.percent) / 100,
						})}
					</span>
				</>
			)}
		</>
	);
}

function MediaActions(props: {
	readonly compact: boolean;
	readonly config: MediaStatusRailConfig;
	readonly media: MediaEntitySummaryValue;
}) {
	const { media, config } = props;
	const monitoring = useMediaMonitoring({ entityId: media.id, monitored: media.isMonitored });
	const refresh = useMediaProviderRefresh(media);
	const monitorable = media.providerName !== null && isMediaMonitorable(media.schemaSlug);
	return (
		<>
			{config.logActivity === undefined ? null : (
				<MediaLogActivityButton
					entityId={media.id}
					compact={props.compact}
					logger={config.logActivity}
				/>
			)}
			<MediaReviewButton entityId={media.id} logger={config.logActivity} />
			<MediaEntityEditAction
				entityId={media.id}
				isCustom={media.isCustom}
				entitySchemaSlug={media.schemaSlug}
			/>
			{config.ownership === undefined ? null : (
				<MediaOwnershipControl
					entityId={media.id}
					entityName={media.name}
					compact={props.compact}
					key={`ownership:${media.id}`}
					owned={config.ownership.owned}
				/>
			)}
			<MediaCollectionsControl
				entityId={media.id}
				key={`collections:${media.id}`}
				collections={media.collections}
			/>
			<MediaUserDataControl
				media={media}
				key={`user-data:${media.id}`}
				items={[
					...(monitorable ? [monitoring.item] : []),
					...(refresh.item === undefined ? [] : [refresh.item]),
				]}
			/>
			{monitoring.error}
			{refresh.error}
		</>
	);
}
