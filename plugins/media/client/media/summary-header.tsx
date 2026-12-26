import {
	AssetArtWell,
	type Text,
	useDisplayText,
	useEntityName,
	useFormatters,
	usePluginIdentity,
	usePluginUserSettings,
	useRyot,
	useUserPreferences,
} from "@ryot-io/plugin-client-sdk/react";
import {
	Badge,
	Button,
	DetailHeader,
	type MenuItem,
	ProgressBar,
	RatingValue,
	Skeleton,
} from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import {
	artworkFit,
	fieldSyncState,
	isTitleProvisional,
	TranslationChip,
} from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import { createContext, useContext, useEffect, useEffectEvent, useRef } from "react";

import type { MediaActivityProfile } from "../../shared/media-activity-profiles";
import { isMediaMonitorable } from "../../shared/media-schema-slugs";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { useMediaEditItem } from "../entity-editor/edit-action";
import { useMediaCopy, useMediaMessages } from "../messages";
import { mediaProgressLabel } from "./activity-copy";
import { type MarkableTitle, titleLead } from "./activity-log/title-mark";
import { useMediaCollections } from "./collections";
import { mediaArtworkClass } from "./entity-presentation";
import { useMediaMonitoring } from "./monitoring";
import { useMediaCopies } from "./ownership";
import {
	MediaDescription,
	MediaExternalLink,
	MediaFactRow,
	type MediaLabelledFact,
} from "./primitives";
import { useMediaProviderRefresh } from "./provider-refresh";
import { useMediaReviewForm } from "./review";
import {
	awaitsLocalizedArtwork,
	mediaCollectionsLabel,
	type MediaEntitySummaryValue,
	type MediaStatusRailConfig,
	type MediaSummaryArtwork,
	mediaSummaryArtworkAsset,
	type MediaSummaryHeaderDetail,
} from "./summary-state";
import {
	TitleBacklogButton,
	TitleLeadActions,
	useTitleBacklogItem,
	useTitleLogForm,
} from "./title-mark";
import { MediaUserDataControl } from "./user-data";

/** Whether the page's address asks for the rating form. */
export const RateRequestedContext = createContext(false);

type MediaSummaryHeaderProps = {
	readonly compact: boolean;
	readonly artwork: MediaSummaryArtwork;
	readonly media: MediaEntitySummaryValue;
	readonly detail: MediaSummaryHeaderDetail;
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
	const copy = useMediaCopy();
	const { text } = copy;
	const inCollections = mediaCollectionsLabel(copy, media.collections);
	const poster = mediaSummaryArtworkAsset(media);
	const art = (
		<AssetArtWell
			asset={poster}
			loading="eager"
			monogram={media.name}
			fit={artworkFit(artwork.aspect)}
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
	const scale = useUserPreferences().data?.ratingScale;
	const rating = detail.userRating ?? null;
	const labelledFacts: readonly MediaLabelledFact[] = [
		...(rating === null || scale === undefined
			? []
			: [
					{
						label: text("browse.field.user-rating"),
						value: <RatingValue scale={scale} rating={rating} />,
					},
				]),
		...detail.facts.filter((fact) => fact.inline !== true),
	];
	const { status } = detail.rail;
	const formatters = useFormatters();
	const meta = [
		...(detail.identityDetail === undefined ? [] : [detail.identityDetail]),
		...inlineFacts.map((fact) => fact.value),
		...(inCollections === undefined ? [] : [inCollections]),
	];
	const display = useDisplayText();
	const entityName = useEntityName();
	return (
		<DetailHeader
			media={art}
			compact={compact}
			title={entityName(media)}
			wideMedia={artwork.aspect === "wide"}
			status={status === undefined ? undefined : <MediaStatus status={status} />}
			actions={<MediaActions media={media} key={media.id} compact={compact} config={detail.rail} />}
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
			{labelledFacts.length === 0 ? null : <MediaFactRow compact={compact} facts={labelledFacts} />}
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
	);
}

function MediaStatus(props: { readonly status: NonNullable<MediaStatusRailConfig["status"]> }) {
	const { status } = props;
	const text = useMediaMessages();
	const formatters = useFormatters();
	const percent = status.progress?.progressPercent ?? null;
	const progress =
		status.progress === undefined
			? undefined
			: mediaProgressLabel({ text, formatters }, status.progress);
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

/** Leads that are one button leave room for a second: the backlog before tracking, a rating after. */
const secondAction = (
	logger: undefined | MediaActivityProfile,
	title: undefined | MarkableTitle,
) => {
	if (logger === undefined || title === undefined) {
		return "review";
	}
	const { kind } = titleLead(logger, title);
	if (kind !== "log" && kind !== "mark") {
		return undefined;
	}
	return title.state === "untracked" ? "backlog" : "review";
};

/** Two main buttons; everything else a title offers is in its menu. */
function MediaActions(props: {
	readonly compact: boolean;
	readonly config: MediaStatusRailConfig;
	readonly media: MediaEntitySummaryValue;
}) {
	const { media, config, compact } = props;
	const { logActivity } = config;
	const entityName = useEntityName();
	const text = useMediaMessages();
	const menuRef = useRef<null | HTMLButtonElement>(null);
	const title =
		config.markable === undefined || logActivity === undefined
			? undefined
			: { ...config.markable, name: entityName(media) };
	const second = secondAction(logActivity, title);
	const monitoring = useMediaMonitoring({ entityId: media.id, monitored: media.isMonitored });
	const refresh = useMediaProviderRefresh(media);
	const review = useMediaReviewForm({ entityId: media.id, logger: logActivity });
	const ryot = useRyot();
	const rateRequested = useContext(RateRequestedContext);
	const openRequestedReview = useEffectEvent(() => {
		ryot.navigation.pageSearch.replace({ rate: null });
		review.openForm(menuRef.current);
	});
	useEffect(() => {
		if (rateRequested) {
			openRequestedReview();
		}
	}, [rateRequested]);
	const backlog = useTitleBacklogItem(title);
	const collections = useMediaCollections({ entityId: media.id, collections: media.collections });
	const copies = useMediaCopies({
		compact,
		entityId: media.id,
		triggerRef: menuRef,
		entityName: entityName(media),
		entitySchemaSlug: media.schemaSlug,
	});
	const edit = useMediaEditItem({
		entityId: media.id,
		entitySchemaSlug: media.schemaSlug,
		isCustom: media.isCustom && media.restriction === null,
	});
	const { form, openLog } = useTitleLogForm({ entityId: media.id, logger: logActivity });
	usePluginUserSettings(usePluginIdentity(PLUGIN_PACKAGE_ID).pluginId);
	const monitorable = media.providerName !== null && isMediaMonitorable(media.schemaSlug);
	const reviewButton = (
		<Button size="lg" variant="secondary" onClick={(event) => review.openForm(event.currentTarget)}>
			<AppIcon name="star" />
			{review.label}
		</Button>
	);
	const items: readonly (MenuItem | undefined)[] = [
		logActivity === undefined
			? undefined
			: { key: "log", label: text("log.title"), onSelect: () => openLog(menuRef.current) },
		second === "review"
			? undefined
			: { key: "review", label: review.label, onSelect: () => review.openForm(menuRef.current) },
		second === "backlog" ? undefined : backlog.item,
		title === undefined
			? undefined
			: {
					key: "collections",
					label: collections.label,
					onSelect: collections.open,
					disabled: collections.disabled,
				},
		config.ownable === true ? copies.item : undefined,
		edit,
		monitorable ? monitoring.item : undefined,
		refresh.item,
	];
	const leads =
		title === undefined || logActivity === undefined ? (
			<>
				{reviewButton}
				<Button
					size="lg"
					variant="secondary"
					onClick={collections.open}
					disabled={collections.disabled}
				>
					<AppIcon name="layers-3" />
					{collections.label}
				</Button>
			</>
		) : (
			<TitleLeadActions title={title} onLog={openLog} logger={logActivity}>
				{second === "backlog" ? <TitleBacklogButton title={title} /> : null}
				{second === "review" ? reviewButton : null}
			</TitleLeadActions>
		);
	return (
		<>
			{compact ? (
				<div className="flex min-w-0 flex-1 flex-wrap gap-2 *:flex-auto">{leads}</div>
			) : (
				leads
			)}
			<MediaUserDataControl
				media={media}
				items={items}
				triggerRef={menuRef}
				key={`user-data:${media.id}`}
			/>
			{form}
			{review.form}
			{copies.dialogs}
			{backlog.error}
			{refresh.error}
			{monitoring.error}
			{collections.error}
		</>
	);
}
