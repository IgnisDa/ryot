import {
	AssetArtWell,
	createRyotQuery,
	type DeviceStorageState,
	ManagedAssetProvider,
	useBackgroundSubmission,
	useDeviceStorage,
	useDisplayText,
	usePluginIdentity,
	useRyotInfiniteQuery,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect, Schema } from "@ryot-io/plugin-kit/effect";
import { nextPageCursor } from "@ryot-io/plugin-kit/ryotql";
import {
	CheckButton,
	ChipRadioGroup,
	EmptyState,
	LoadMoreButton,
	Select,
	SettleOnDone,
	StatusMessage,
} from "@ryot-io/plugin-ui-sdk";
import { markdownPlainText } from "@ryot-io/plugin-ui-sdk/markdown";
import { fieldSyncState, isTitleProvisional, SyncPip } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import { type ReactNode, useState } from "react";

import type { MediaActivityProfile } from "../../shared/media-activity-profiles";
import { catalogMessage } from "../../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import type { ShowEpisodeOrder } from "../../shared/show-episode-order";
import {
	SHOW_SEASON_LIMIT,
	showEpisodeCreditRecipes,
	showOrderEpisodesRecipe,
	showOrderGroupCoverageRecipe,
	showSeasonEpisodesRecipe,
	showSeasonsRecipe,
} from "../../shared/show-recipes";
import { MediaChildCreateAction, MediaChildEditAction } from "../entity-editor/edit-action";
import { logActivitySubmission } from "../media/activity-log/queries";
import { isSubmitting } from "../media/activity-log/state";
import { type MediaCursorPage, mediaCursorPageError } from "../media/cursor-page-state";
import { watchEntityItems } from "../media/entity-watch";
import { createMediaEpisodeCredits } from "../media/episode-credits";
import {
	type MediaEpisodePageInput,
	MediaEpisodePages,
	type MediaEpisodePagesCopy,
	type MediaEpisodeRender,
} from "../media/episodes";
import { mediaEpisodeNumberLabel } from "../media/episodes-state";
import { useMediaChildGallery } from "../media/image-gallery";
import { useOpenedContainer } from "../media/opened-container";
import { MediaLoadError, MediaProgressBar, MediaRefreshStatus } from "../media/primitives";
import { MediaChildReviewButton } from "../media/review";
import { type MediaText, useMediaCopy, useMediaMessages } from "../messages";
import {
	orderByExternalIds,
	resolveShowEpisodeOrder,
	showEpisodeOrderStorageKey,
	showOrderEpisodePage,
} from "./episode-order-state";
import {
	mapShowSeasons,
	selectedShowSeason,
	showCoverageAiredLabel,
	showCoverageCompletionPercent,
	type ShowEpisode,
	showEpisodeOriginLabel,
	type ShowOrderEpisode,
	type ShowOrderGroupCoverage,
	type ShowSeason,
	showSeasonAsset,
	showSeasonDescription,
	showSeasonLabel,
	type ShowSeasonList,
	showSeasonReleaseLabel,
	showSeasonsError,
	showSeasonsManagedAssets,
	type ShowSeasonsResult,
	type ShowSeasonsState,
} from "./episodes-state";

const SHOW_EPISODE_PAGE_LIMIT = 60;

const showSeasonsQuery = createRyotQuery<
	{ readonly entityId: string; readonly after: null | string },
	ShowSeasonsResult
>(
	({ input, client }) =>
		client.data.query(
			showSeasonsRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
			{ entityId: input.entityId },
			{ pages: { seasons: { limit: SHOW_SEASON_LIMIT, after: input.after ?? undefined } } },
		),
	{
		entityWatch: ({ data, input }) => ({
			foreground: [input.entityId],
			visible: data?.seasons.items.map(({ id }) => id) ?? [],
		}),
	},
);

const showSeasonEpisodesQuery = createRyotQuery<
	MediaEpisodePageInput,
	MediaCursorPage<ShowEpisode>
>(
	({ input, client }) =>
		client.data.query(
			showSeasonEpisodesRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
			{ containerId: input.containerId },
			{ pages: { episodes: { limit: SHOW_EPISODE_PAGE_LIMIT, after: input.after ?? undefined } } },
		),
	{
		entityWatch: ({ data, input }) => ({
			visible: data?.items.map(({ id }) => id) ?? [],
			foreground: [input.entityId, input.containerId],
		}),
	},
);

type ShowOrderEpisodePageInput = MediaEpisodePageInput<{
	readonly episodeExternalIds: readonly string[];
}>;

/** One page of an order group: the next slice of its episode ids, in the group's order. */
const showOrderEpisodesQuery = createRyotQuery<
	ShowOrderEpisodePageInput,
	MediaCursorPage<ShowOrderEpisode>
>(
	({ input, client }) => {
		const page = showOrderEpisodePage(
			input.episodeExternalIds,
			input.after,
			SHOW_EPISODE_PAGE_LIMIT,
		);
		if (page === null) {
			return Effect.succeed({ items: [], pageInfo: { nextCursor: null } });
		}
		return Effect.map(
			client.data.query(
				showOrderEpisodesRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
				{ entityId: input.entityId, externalIds: page.externalIds },
			),
			(rows) => ({
				pageInfo: { nextCursor: page.nextCursor },
				items: orderByExternalIds(rows, page.externalIds),
			}),
		);
	},
	{ entityWatch: watchEntityItems },
);

const showOrderGroupCoverageQuery = createRyotQuery<
	{ readonly entityId: string; readonly externalIds: readonly string[] },
	ShowOrderGroupCoverage
>(
	({ input, client }) => {
		const [first, ...rest] = input.externalIds;
		return first === undefined
			? Effect.succeed(null)
			: client.data.query(
					showOrderGroupCoverageRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
					{ entityId: input.entityId, externalIds: [first, ...rest] },
				);
	},
	{ entityWatch: ({ input }) => ({ visible: [], foreground: [input.entityId] }) },
);

const showActivityEpisode = (episode: ShowEpisode | ShowOrderEpisode) => ({
	id: episode.id,
	name: episode.name,
	state: episode.state,
	runtime: episode.runtime,
	position: episode.position,
	seasonNumber: episode.seasonNumber,
	episodeNumber: episode.episodeNumber,
	progressPercent: episode.progressPercent,
});

export const SHOW_EPISODE_RENDER: MediaEpisodeRender<ShowEpisode> = {
	aspect: "wide",
	entitySchemaSlug: "show-episode",
	originLabel: showEpisodeOriginLabel,
	activityEpisode: showActivityEpisode,
	numberLabel: mediaEpisodeNumberLabel,
	stateLabels: {
		untracked: undefined,
		complete: catalogMessage("episodes.state-watched"),
		in_progress: catalogMessage("browse.status.in-progress"),
	},
	credits: createMediaEpisodeCredits({
		recipes: showEpisodeCreditRecipes,
		copy: {
			title: catalogMessage("credits.cast-crew"),
			crew: catalogMessage("episode-credits.crew"),
			fullCredits: catalogMessage("episode-credits.full"),
			guestStars: catalogMessage("episode-credits.guest-stars"),
		},
	}),
};

const SHOW_ORDER_EPISODE_RENDER: MediaEpisodeRender<ShowOrderEpisode> = {
	...SHOW_EPISODE_RENDER,
	numberLabel: showEpisodeOriginLabel,
	activityEpisode: showActivityEpisode,
};

const showEpisodePagesCopy = (text: MediaText): MediaEpisodePagesCopy => ({
	empty: text("show.season-empty"),
	error: { title: text("show.season-failed") },
	loading: { title: text("show.season-loading") },
});

const showOrderEpisodePagesCopy = (text: MediaText): MediaEpisodePagesCopy => ({
	empty: text("show.group-empty"),
	loading: { title: text("episodes.loading") },
	error: mediaCursorPageError(text, "episodes"),
});

export function ShowEpisodesTab(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly safeAreaTop: number;
	readonly logger: MediaActivityProfile;
	readonly summary: undefined | { readonly isCustom: boolean; readonly nextUp: null | ShowEpisode };
}) {
	const text = useMediaMessages();
	const identity = usePluginIdentity(PLUGIN_PACKAGE_ID);
	const storage = useDeviceStorage({
		schema: Schema.String,
		pluginId: identity.pluginId,
		key: showEpisodeOrderStorageKey(props.entityId),
	});
	const { summary } = props;
	const nextUp = summary?.nextUp ?? null;
	// Kept from the first load, so finishing a season doesn't turn the page to the next one.
	const [openedOn, setOpenedOn] = useState<null | { readonly season: null | number }>(null);
	if (openedOn === null && summary !== undefined) {
		setOpenedOn({ season: nextUp?.seasonNumber ?? null });
	}
	if (storage.status === "loading") {
		return <StatusMessage tone="pending">{text("episodes.loading")}</StatusMessage>;
	}
	return (
		<ShowEpisodesWithOrder
			nextUp={nextUp}
			storage={storage}
			logger={props.logger}
			compact={props.compact}
			entityId={props.entityId}
			safeAreaTop={props.safeAreaTop}
			editable={summary?.isCustom === true}
			currentSeason={openedOn?.season ?? null}
		/>
	);
}

function ShowAddSeasonAction(props: {
	readonly entityId: string;
	readonly lastSeasonNumber?: null | number;
}) {
	const text = useMediaMessages();
	return (
		<div className="flex">
			<MediaChildCreateAction
				childSchemaSlug="show-season"
				label={text("show.add-season")}
				parentEntityId={props.entityId}
				initialProperties={{ seasonNumber: (props.lastSeasonNumber ?? 0) + 1 }}
			/>
		</div>
	);
}

function ShowEpisodeOrderSelector(props: {
	readonly selected: null | ShowEpisodeOrder;
	readonly orders: readonly ShowEpisodeOrder[];
	readonly onSelect: (orderId: null | string) => void;
}) {
	const text = useMediaMessages();
	const displayText = useDisplayText();
	if (props.orders.length === 0) {
		return null;
	}
	return (
		<Select
			label={text("show.order-label")}
			className="w-full max-w-64 self-end"
			value={props.selected?.externalId ?? ""}
			onChange={(value) => props.onSelect(value === "" ? null : value)}
			choices={[
				{ value: "", label: text("show.order-aired") },
				...props.orders.map((order) => ({
					value: order.externalId,
					label: displayText(order.name),
				})),
			]}
		/>
	);
}

function ShowOrderGroupHeader(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly group: ShowEpisodeOrder["groups"][number];
}) {
	const result = useRyotQuery(showOrderGroupCoverageQuery, {
		entityId: props.entityId,
		externalIds: props.group.episodeExternalIds,
	});
	const copy = useMediaCopy();
	const coverage = result.data ?? null;
	const percent = coverage === null ? undefined : showCoverageCompletionPercent(coverage);
	const meta = coverage === null ? undefined : showCoverageAiredLabel(copy.text, coverage);
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-col gap-1">
				<p className="text-heading font-semibold text-text">{props.group.name}</p>
				{meta === undefined ? null : <p className="text-label text-text-muted">{meta}</p>}
			</div>
			{percent === undefined ? null : <MediaProgressBar percent={percent} />}
		</div>
	);
}

function ShowSeasonCheck(props: {
	readonly label: string;
	readonly entityId: string;
	readonly season: ShowSeason;
}) {
	const { season } = props;
	const text = useMediaMessages();
	const saving = useBackgroundSubmission(logActivitySubmission);
	const pending = isSubmitting(saving.state);
	const done = pending || season.watchedTotal >= season.episodeTotal;
	if (season.episodeTotal === 0) {
		return null;
	}
	return (
		<div className="flex shrink-0 flex-col items-end">
			<SettleOnDone done={done}>
				<CheckButton
					done={done}
					disabled={done}
					progress={season.watchedTotal / season.episodeTotal}
					label={
						done
							? text("show.season-watched", { season: props.label })
							: text("show.season-mark", { season: props.label })
					}
					onClick={() =>
						saving.submit({
							label: catalogMessage("show.season-watched", { season: props.label }),
							entry: {
								kind: "season",
								when: { kind: "now" },
								seasonEntityId: season.id,
								parentEntityId: props.entityId,
							},
						})
					}
				/>
			</SettleOnDone>
			{saving.error === null ? null : (
				<StatusMessage tone="error" className="text-label">
					{text("log.save-failed")}
				</StatusMessage>
			)}
		</div>
	);
}

/** An episode order's groups in place of seasons; it starts on the first group. */
function ShowOrderBrowser(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly safeAreaTop: number;
	readonly order: ShowEpisodeOrder;
	readonly logger: MediaActivityProfile;
}) {
	const { order } = props;
	const text = useMediaMessages();
	const displayText = useDisplayText();
	const [selectedIndex, setSelectedIndex] = useState(0);
	const index = selectedIndex < order.groups.length ? selectedIndex : 0;
	const group = order.groups[index];
	if (group === undefined) {
		return <EmptyState title={text("show.empty-title")} />;
	}
	return (
		<>
			{order.groups.length === 1 ? null : (
				<ChipRadioGroup
					overflow="scroll"
					value={String(index)}
					label={text("show.group-label")}
					onChange={(value) => setSelectedIndex(Number(value))}
					options={order.groups.map((option, optionIndex) => ({
						value: String(optionIndex),
						label: displayText(option.name),
					}))}
				/>
			)}
			<ShowOrderGroupHeader group={group} compact={props.compact} entityId={props.entityId} />
			<MediaEpisodePages
				nextUp={null}
				editable={false}
				compact={props.compact}
				entityId={props.entityId}
				query={showOrderEpisodesQuery}
				safeAreaTop={props.safeAreaTop}
				render={SHOW_ORDER_EPISODE_RENDER}
				copy={showOrderEpisodePagesCopy(text)}
				containerId={`${order.externalId}:${index}`}
				scope={{ episodeExternalIds: group.episodeExternalIds }}
				log={{ logger: props.logger, parentEntityId: props.entityId }}
			/>
		</>
	);
}

function ShowSeasonBrowser(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly editable: boolean;
	readonly safeAreaTop: number;
	readonly seasonTotal: number;
	readonly pagination?: ReactNode;
	readonly seasons: ShowSeasonList;
	readonly selectedId: null | string;
	readonly nextUp: null | ShowEpisode;
	readonly logger: MediaActivityProfile;
	readonly currentSeason: null | number;
	readonly lastSeasonNumber: null | number;
	readonly onSelect: (seasonId: string) => void;
}) {
	const { nextUp } = props;
	const copy = useMediaCopy();
	const displayText = useDisplayText();
	const { text } = copy;
	const season = selectedShowSeason(props.seasons, props.selectedId, props.currentSeason);
	return (
		<ManagedAssetProvider assets={showSeasonsManagedAssets(props.seasons)}>
			<p className="text-label text-text-muted">
				{text("show.season-count", { count: props.seasonTotal })}
			</p>
			{props.seasons.length === 1 ? null : (
				<ChipRadioGroup
					value={season.id}
					overflow="scroll"
					onChange={props.onSelect}
					label={text("episodes.season")}
					options={props.seasons.map((option) => ({
						value: option.id,
						label: displayText(showSeasonLabel(text, option)),
					}))}
				/>
			)}
			{props.pagination}
			{props.editable ? (
				<ShowAddSeasonAction entityId={props.entityId} lastSeasonNumber={props.lastSeasonNumber} />
			) : null}
			<ShowSeasonHeader
				season={season}
				key={season.id}
				compact={props.compact}
				entityId={props.entityId}
				editable={props.editable}
				safeAreaTop={props.safeAreaTop}
			/>
			<MediaEpisodePages
				containerId={season.id}
				compact={props.compact}
				editable={props.editable}
				entityId={props.entityId}
				render={SHOW_EPISODE_RENDER}
				safeAreaTop={props.safeAreaTop}
				query={showSeasonEpisodesQuery}
				copy={showEpisodePagesCopy(text)}
				log={{ logger: props.logger, parentEntityId: props.entityId }}
				nextUp={nextUp?.seasonNumber === season.seasonNumber ? nextUp : null}
			/>
		</ManagedAssetProvider>
	);
}

function ShowEpisodes(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly editable: boolean;
	readonly safeAreaTop: number;
	readonly refresh: () => void;
	readonly pagination?: ReactNode;
	readonly state: ShowSeasonsState;
	readonly selectedId: null | string;
	readonly nextUp: null | ShowEpisode;
	readonly logger: MediaActivityProfile;
	readonly currentSeason: null | number;
	readonly order: null | ShowEpisodeOrder;
	readonly onSelect: (seasonId: string) => void;
	readonly onSelectOrder: (orderId: null | string) => void;
}) {
	const { state, order } = props;
	const text = useMediaMessages();
	if (state.status === "loading") {
		return <StatusMessage tone="pending">{text("episodes.loading")}</StatusMessage>;
	}
	if (state.status === "transport-error" || state.status === "malformed") {
		return <MediaLoadError onRetry={props.refresh} message={showSeasonsError(text).title} />;
	}
	if (state.status === "empty") {
		return (
			<div className={clsx("flex flex-col", props.compact ? "gap-5 pt-6" : "gap-6 pt-8")}>
				<EmptyState
					title={text("show.empty-title")}
					action={props.editable ? <ShowAddSeasonAction entityId={props.entityId} /> : undefined}
				/>
			</div>
		);
	}
	return (
		<div className={clsx("flex flex-col", props.compact ? "gap-5 pt-6" : "gap-6 pt-8")}>
			<ShowEpisodeOrderSelector
				selected={order}
				orders={state.episodeOrders}
				onSelect={props.onSelectOrder}
			/>
			{order === null ? (
				<ShowSeasonBrowser
					logger={props.logger}
					nextUp={props.nextUp}
					seasons={state.seasons}
					compact={props.compact}
					editable={props.editable}
					entityId={props.entityId}
					onSelect={props.onSelect}
					pagination={props.pagination}
					selectedId={props.selectedId}
					seasonTotal={state.seasonTotal}
					safeAreaTop={props.safeAreaTop}
					currentSeason={props.currentSeason}
					lastSeasonNumber={state.lastSeasonNumber}
				/>
			) : (
				<ShowOrderBrowser
					order={order}
					logger={props.logger}
					key={order.externalId}
					compact={props.compact}
					entityId={props.entityId}
					safeAreaTop={props.safeAreaTop}
				/>
			)}
		</div>
	);
}

function ShowEpisodesWithOrder(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly editable: boolean;
	readonly safeAreaTop: number;
	readonly nextUp: null | ShowEpisode;
	readonly logger: MediaActivityProfile;
	readonly currentSeason: null | number;
	readonly storage: Extract<DeviceStorageState<string>, { readonly status: "ready" }>;
}) {
	const { storage } = props;
	const text = useMediaMessages();
	const [selectedId, setSelectedId] = useState(useOpenedContainer());
	const result = useRyotInfiniteQuery(
		showSeasonsQuery,
		{ entityId: props.entityId },
		{
			initialPageParam: null,
			getPageInput: (input, after: null | string) => ({ ...input, after }),
			getNextPageParam: (page) => (page === null ? null : nextPageCursor(page.seasons)),
		},
	);
	const first = result.pages[0];
	const state = mapShowSeasons({
		...result,
		data:
			first === undefined || first === null
				? first
				: {
						...first,
						seasons: {
							...first.seasons,
							items: result.pages.flatMap((page) => page?.seasons.items ?? []),
						},
					},
	});
	const order =
		state.status === "ready" ? resolveShowEpisodeOrder(state.episodeOrders, storage.value) : null;
	let pagination: ReactNode = null;
	if (result.isError && result.errorOperation === "append") {
		pagination = (
			<StatusMessage
				tone="error"
				action={{ onClick: result.retry, label: text("common.action.try-again") }}
			>
				{showSeasonsError(text).title}
			</StatusMessage>
		);
	} else if (result.hasNextPage) {
		pagination = (
			<LoadMoreButton
				disabled={result.isFetching}
				onClick={result.fetchNextPage}
				label={text("episodes.seasons-load-more")}
				isFetchingNextPage={result.isFetchingNextPage}
			/>
		);
	}
	return (
		<>
			{result.errorOperation === "refresh" ? <MediaRefreshStatus result={result} /> : null}
			<ShowEpisodes
				order={order}
				state={state}
				logger={props.logger}
				nextUp={props.nextUp}
				selectedId={selectedId}
				compact={props.compact}
				pagination={pagination}
				onSelect={setSelectedId}
				refresh={result.refetch}
				editable={props.editable}
				entityId={props.entityId}
				safeAreaTop={props.safeAreaTop}
				currentSeason={props.currentSeason}
				onSelectOrder={(orderId) => (orderId === null ? storage.remove() : storage.set(orderId))}
			/>
		</>
	);
}

function ShowSeasonHeader(props: {
	readonly entityId: string;
	readonly compact: boolean;
	readonly editable: boolean;
	readonly season: ShowSeason;
	readonly safeAreaTop: number;
}) {
	const { season } = props;
	const copy = useMediaCopy();
	const { text } = copy;
	const label = showSeasonLabel(text, season);
	const { button, artwork, gallery } = useMediaChildGallery({
		compact: props.compact,
		safeAreaTop: props.safeAreaTop,
		entity: { ...season, name: label },
	});
	const release = showSeasonReleaseLabel(copy.formatters, season);
	const description = showSeasonDescription(season);
	const meta = [
		release === undefined ? undefined : text("show.released", { date: release }),
		showCoverageAiredLabel(text, season),
	].filter((part) => part !== undefined);
	return (
		<div className="flex flex-col gap-3">
			<div className={clsx("flex items-start", props.compact ? "gap-3" : "gap-4")}>
				{artwork(
					<AssetArtWell
						monogram={season.name}
						asset={showSeasonAsset(season)}
						state={fieldSyncState(showSeasonAsset(season), season)}
						className={clsx("aspect-2/3 shrink-0", props.compact ? "w-11" : "w-14")}
					/>,
					"shrink-0",
				)}
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<p className="text-heading font-semibold text-text">
						{label}
						{isTitleProvisional(season) && <SyncPip className="ml-1.5" reason="translating" />}
					</p>
					{meta.length === 0 ? null : (
						<p className="flex flex-wrap gap-x-3 text-label text-text-muted">
							{meta.map((part) => (
								<span key={part}>{part}</span>
							))}
						</p>
					)}
				</div>
				<ShowSeasonCheck label={label} season={season} entityId={props.entityId} />
			</div>
			<div className="flex flex-wrap gap-2">
				<MediaChildReviewButton label={label} entityId={season.id} />
				{button}
				{props.editable ? (
					<>
						<MediaChildEditAction
							entityId={season.id}
							childSchemaSlug="show-season"
							label={text("show.edit-season")}
						/>
						<MediaChildCreateAction
							parentEntityId={season.id}
							childSchemaSlug="show-episode"
							label={text("podcast.add-episode")}
							initialProperties={{
								seasonNumber: season.seasonNumber,
								episodeNumber: season.episodeTotal + season.upcomingTotal + 1,
							}}
						/>
					</>
				) : null}
			</div>
			{description === undefined ? null : (
				<p className="line-clamp-2 text-label text-text">{markdownPlainText(description)}</p>
			)}
			{gallery}
		</div>
	);
}
