import type { EntitySettleReason } from "@ryot-io/plugin-client-sdk";
import {
	AssetArtWell,
	type Text,
	useDisplayText,
	useEntityName,
	useFormatters,
	usePluginIdentity,
	usePluginUserSettings,
} from "@ryot-io/plugin-client-sdk/react";
import { Badge, Button, DetailHeader, ProgressBar, Skeleton } from "@ryot-io/plugin-ui-sdk";
import { markdownPlainText } from "@ryot-io/plugin-ui-sdk/markdown";
import {
	fieldSyncState,
	isTitleProvisional,
	SettleHighlight,
	TranslationChip,
} from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import { useRef, useState } from "react";

import { isMediaMonitorable } from "../../shared/media-schema-slugs";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { MediaEntityEditAction } from "../entity-editor/edit-action";
import { useMediaMessages } from "../messages";
import { mediaProgressLabel } from "./activity-copy";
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
import { TitleBacklogButton, TitleLeadActions, useTitleLogForm } from "./title-mark";
import { MediaUserDataControl } from "./user-data";

type MediaSummaryHeaderProps = {
	readonly compact: boolean;
	readonly artwork: MediaSummaryArtwork;
	readonly media: MediaEntitySummaryValue;
	readonly detail: MediaSummaryHeaderDetail;
	readonly settled: undefined | EntitySettleReason;
};

const SKELETON_ARTWORK_CLASS = {
	other: { compact: "h-42 w-28", regular: "h-72 w-48" },
	wide: { regular: "h-49.5 w-88", compact: "aspect-video w-full" },
};

export function MediaSummarySkeleton(props: {
	readonly title: Text;
	readonly compact: boolean;
	readonly artwork: MediaSummaryArtwork;
}) {
	const artworkClass =
		SKELETON_ARTWORK_CLASS[props.artwork.aspect === "wide" ? "wide" : "other"][
			props.compact ? "compact" : "regular"
		];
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
			<Skeleton className={clsx("shrink-0 rounded-sm", artworkClass)} />
			{lines}
		</div>
	);
}

export function MediaSummaryHeader(props: MediaSummaryHeaderProps) {
	const { media, detail, compact, artwork } = props;
	const poster = mediaSummaryArtworkAsset(media);
	const art = (
		<AssetArtWell
			asset={poster}
			loading="eager"
			fit={artwork.fit}
			monogram={media.name}
			icon={media.restriction === null ? undefined : "lock"}
			state={awaitsLocalizedArtwork(media) ? "pending" : fieldSyncState(poster, media)}
			className={mediaArtworkClass({ compact, layout: "grid", aspect: artwork.aspect })}
			srcSet={
				poster?.type === "remote" && poster.thumbnailUrl !== undefined
					? `${poster.thumbnailUrl} 1x, ${poster.url} 2x`
					: undefined
			}
		/>
	);
	const inlineFacts = detail.facts.filter((fact) => fact.inline === true);
	const labelledFacts = detail.facts.filter((fact) => fact.inline !== true);
	const { status } = detail.rail;
	const text = useMediaMessages();
	const formatters = useFormatters();
	const meta = [
		...(detail.identityDetail === undefined ? [] : [detail.identityDetail]),
		...inlineFacts.map((fact) => fact.value),
	];
	const display = useDisplayText();
	const entityName = useEntityName();
	return (
		<SettleHighlight reason={props.settled} className="rounded-lg">
			<DetailHeader
				media={art}
				compact={compact}
				title={entityName(media)}
				wideMedia={artwork.aspect === "wide"}
				status={status === undefined ? undefined : <MediaStatus status={status} />}
				actions={
					<MediaActions media={media} key={media.id} compact={compact} config={detail.rail} />
				}
				meta={
					meta.length === 0
						? undefined
						: meta.map((part) => (
								<span key={part} className="tabular-nums">
									{part}
								</span>
							))
				}
			>
				{detail.tagsPending === true ? <Skeleton className="my-1 h-3 w-40" /> : null}
				{detail.tags.length === 0 ? null : (
					<p className="text-label text-text-muted">
						{formatters.list({ type: "unit", style: "short" }).format(detail.tags)}
					</p>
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
						<TranslationChip />
					</div>
				)}
			</DetailHeader>
		</SettleHighlight>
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
	const percent = status.progress?.progressPercent ?? null;
	const progress =
		status.progress === undefined ? undefined : mediaProgressLabel(text, status.progress);
	return (
		<>
			{status.tone === "danger" || status.tone === "warning" ? (
				<Badge variant={status.tone}>{status.label}</Badge>
			) : (
				<span
					className={clsx(
						"text-label font-medium",
						status.tone === "success" ? "text-brand-text" : "text-text-muted",
					)}
				>
					{status.label}
				</span>
			)}
			{percent === null ? null : (
				<ProgressBar
					max={100}
					tone="success"
					value={percent}
					className="w-16"
					label={text("primitives.progress")}
				/>
			)}
			{progress === undefined ? null : (
				<span className="text-label text-text-muted tabular-nums">{progress}</span>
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
	const entityName = useEntityName();
	const text = useMediaMessages();
	const { markable, logActivity } = config;
	const menuRef = useRef<null | HTMLButtonElement>(null);
	const { form, openLog } = useTitleLogForm({
		entityId: media.id,
		logger: logActivity,
		compact: props.compact,
	});
	usePluginUserSettings(usePluginIdentity(PLUGIN_PACKAGE_ID).pluginId);
	return (
		<>
			{markable === undefined || logActivity === undefined ? null : (
				<>
					<TitleLeadActions
						onLog={openLog}
						logger={logActivity}
						title={{ ...markable, name: entityName(media) }}
					/>
					<TitleBacklogButton title={markable} />
				</>
			)}
			<MediaReviewButton entityId={media.id} logger={config.logActivity} />
			{media.restriction === null ? (
				<MediaEntityEditAction
					entityId={media.id}
					isCustom={media.isCustom}
					entitySchemaSlug={media.schemaSlug}
				/>
			) : null}
			{config.ownership === undefined ? null : (
				<MediaOwnershipControl
					entityId={media.id}
					compact={props.compact}
					key={`ownership:${media.id}`}
					entityName={entityName(media)}
					owned={config.ownership.owned}
				/>
			)}
			<div className="flex items-center gap-2">
				<MediaCollectionsControl
					entityId={media.id}
					key={`collections:${media.id}`}
					collections={media.collections}
				/>
				<MediaUserDataControl
					media={media}
					triggerRef={menuRef}
					key={`user-data:${media.id}`}
					items={[
						...(logActivity === undefined
							? []
							: [
									{
										key: "log",
										label: text("log.title"),
										onSelect: () => openLog(menuRef.current),
									},
								]),
						...(monitorable ? [monitoring.item] : []),
						...(refresh.item === undefined ? [] : [refresh.item]),
					]}
				/>
			</div>
			{form}
			{monitoring.error}
			{refresh.error}
		</>
	);
}
