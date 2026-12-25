import type { EntitySettleReason, ManagedAssetLocator } from "@ryot-io/plugin-client-sdk";
import {
	type EntityRendererProps,
	usePluginLocation,
	useRyotViewport,
} from "@ryot-io/plugin-client-sdk/plugin";
import {
	collectManagedAssetLocators,
	ManagedAssetProvider,
	type RyotQuery,
	type RyotQueryResult,
	type Text,
	useEntityName,
	useEntitySettle,
	useRyotQuery,
} from "@ryot-io/plugin-client-sdk/react";
import { PluginScreenFrame } from "@ryot-io/plugin-client-sdk/screen";
import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import { EmptyState, type TabOption, Tabs } from "@ryot-io/plugin-ui-sdk";
import { type ReactNode, useEffect, useMemo, useState } from "react";

import { type MediaCopy, type MediaText, useMediaCopy } from "../messages";
import { MediaOverview, type MediaOverviewRelationsRender } from "./overview";
import { mapMediaOverview, type MediaOverviewState } from "./overview-state";
import { MediaPopulationFailure, MediaTranslationFailure } from "./population-failure";
import { MediaLoadError, MediaRefreshStatus } from "./primitives";
import { RatingOnlyContext } from "./review";
import { MediaSummaryHeader, MediaSummarySkeleton } from "./summary-header";
import {
	type MediaEntitySummaryValue,
	type MediaSummaryArtwork,
	mediaSummaryArtworkAsset,
	type MediaSummaryHeaderDetail,
	type MediaSummaryState,
	type MediaSummaryUnavailableReason,
} from "./summary-state";
import { MediaTitleNameContext } from "./title-name";

export type MediaStatusCopy = { readonly title: Text; readonly detail?: Text | undefined };

export type MediaDetailBodyInput<Summary, Overview> = {
	readonly entityId: string;
	readonly compact: boolean;
	readonly safeAreaTop: number;
	readonly refresh: () => void;
	readonly refreshOverview: () => void;
	readonly summaryRefreshStatus: ReactNode;
	readonly overviewRefreshStatus: ReactNode;
	readonly state: MediaSummaryState<Summary>;
	readonly overview: MediaOverviewState<Overview>;
	readonly settled: undefined | EntitySettleReason;
};

const useMediaEntitySettle = (entityId: string) =>
	useEntitySettle(useMemo(() => ({ visible: [], foreground: [entityId] }), [entityId]));

export type MediaOverviewSummarySection<Summary> = (input: {
	readonly summary: Summary;
	readonly compact: boolean;
}) => ReactNode;

type MediaDetailBodyRender<Summary, Overview> = (
	input: MediaDetailBodyInput<Summary, Overview>,
) => ReactNode;

type MediaDetailScreenBase<SummaryData, Summary> = {
	readonly entityId: string;
	readonly summaryQuery: RyotQuery<{ readonly entityId: string }, SummaryData>;
	readonly mapSummary: (result: RyotQueryResult<SummaryData>) => MediaSummaryState<Summary>;
};

export function MediaDetailBody<
	Summary extends MediaEntitySummaryValue,
	Overview,
	TabKey extends string,
>(props: {
	readonly compact: boolean;
	readonly defaultTab: TabKey;
	readonly overviewTab: TabKey;
	readonly safeAreaTop: number;
	readonly refresh: () => void;
	readonly refreshOverview: () => void;
	readonly artwork: MediaSummaryArtwork;
	readonly summaryRefreshStatus: ReactNode;
	readonly overviewRefreshStatus: ReactNode;
	readonly overviewNoticeTitle: LocalMessage;
	readonly state: MediaSummaryState<Summary>;
	readonly tabs: readonly TabOption<TabKey>[];
	readonly overview: MediaOverviewState<Overview>;
	readonly settled: undefined | EntitySettleReason;
	readonly overviewEmpty?: undefined | MediaStatusCopy;
	readonly loading: (text: MediaText) => MediaStatusCopy;
	readonly overviewIsEmpty: (overview: Overview) => boolean;
	readonly summaryError: (text: MediaText) => MediaStatusCopy;
	readonly tabContent: Readonly<Partial<Record<string, ReactNode>>>;
	readonly overviewRelations: MediaOverviewRelationsRender<Overview>;
	readonly overviewLeading?: undefined | MediaOverviewSummarySection<Summary>;
	readonly overviewTrailing?: undefined | MediaOverviewSummarySection<Summary>;
	readonly header: (summary: Summary, copy: MediaCopy) => MediaSummaryHeaderDetail;
	readonly summaryUnavailable: (
		text: MediaText,
		reason: MediaSummaryUnavailableReason,
	) => MediaStatusCopy;
}) {
	const copy = useMediaCopy();
	const entityName = useEntityName();
	const loading = props.loading(copy.text);
	const { state, overviewLeading, overviewTrailing } = props;
	const [activeTab, setActiveTab] = useState<TabKey>(props.defaultTab);
	if (state.status === "loading") {
		return (
			<MediaSummarySkeleton title={loading.title} compact={props.compact} artwork={props.artwork} />
		);
	}
	if (state.status === "transport-error" || state.status === "malformed") {
		return <MediaLoadError onRetry={props.refresh} message={props.summaryError(copy.text).title} />;
	}
	if (state.status === "unavailable") {
		const unavailable = props.summaryUnavailable(copy.text, state.reason);
		return (
			<>
				{props.summaryRefreshStatus}
				<EmptyState title={unavailable.title} description={unavailable.detail} />
			</>
		);
	}
	const { summary } = state;
	const restricted = summary.restriction !== null;
	const tabs = restricted
		? props.tabs.filter(({ value }) => value !== props.overviewTab)
		: props.tabs;
	const shownTab = tabs.some(({ value }) => value === activeTab)
		? activeTab
		: (tabs[0]?.value ?? activeTab);
	return (
		<RatingOnlyContext value={restricted}>
			<MediaTitleNameContext value={entityName(summary)}>
				<ManagedAssetProvider
					assets={collectManagedAssetLocators([mediaSummaryArtworkAsset(summary)])}
				>
					<div className="grid grid-cols-[minmax(0,1fr)] gap-7">
						{props.summaryRefreshStatus}
						{summary.populationStatus.state === "failed" ? (
							<MediaPopulationFailure entityId={summary.id} providerName={summary.providerName} />
						) : null}
						{summary.translationStatus.state === "failed" ? (
							<MediaTranslationFailure entityId={summary.id} />
						) : null}
						<MediaSummaryHeader
							media={summary}
							compact={props.compact}
							settled={props.settled}
							artwork={props.artwork}
							detail={props.header(summary, copy)}
						/>
						<Tabs
							options={tabs}
							value={shownTab}
							className="gap-7"
							onChange={setActiveTab}
							label={copy.text("detail.sections-label")}
						>
							{shownTab === props.overviewTab ? (
								<MediaOverview
									media={summary}
									compact={props.compact}
									overview={props.overview}
									empty={props.overviewEmpty}
									isEmpty={props.overviewIsEmpty}
									safeAreaTop={props.safeAreaTop}
									relations={props.overviewRelations}
									refreshOverview={props.refreshOverview}
									noticeTitle={props.overviewNoticeTitle}
									refreshStatus={props.overviewRefreshStatus}
									leading={
										overviewLeading === undefined
											? undefined
											: (input) => overviewLeading({ ...input, summary })
									}
									trailing={
										overviewTrailing === undefined
											? undefined
											: (input) => overviewTrailing({ ...input, summary })
									}
								/>
							) : (
								props.tabContent[shownTab]
							)}
						</Tabs>
					</div>
				</ManagedAssetProvider>
			</MediaTitleNameContext>
		</RatingOnlyContext>
	);
}

function MediaQueriedDetailScreen<
	SummaryData,
	OverviewData,
	Summary extends MediaEntitySummaryValue,
>(
	props: MediaDetailScreenBase<SummaryData, Summary> & {
		readonly Body: MediaDetailBodyRender<Summary, OverviewData>;
		readonly overviewQuery: RyotQuery<{ readonly entityId: string }, OverviewData>;
		readonly overviewAssets: (overview: OverviewData) => readonly ManagedAssetLocator[];
	},
) {
	const overviewResult = useRyotQuery(props.overviewQuery, { entityId: props.entityId });
	const overview = mapMediaOverview(overviewResult);
	return (
		<MediaDetailFrame
			Body={props.Body}
			overview={overview}
			entityId={props.entityId}
			mapSummary={props.mapSummary}
			summaryQuery={props.summaryQuery}
			overviewData={overviewResult.data}
			refreshOverview={overviewResult.refetch}
			overviewRefreshStatus={<MediaRefreshStatus result={overviewResult} />}
			overviewLocators={overview.status === "ready" ? props.overviewAssets(overview.overview) : []}
		/>
	);
}

function MediaDetailFrame<SummaryData, OverviewData, Summary extends MediaEntitySummaryValue>(
	props: MediaDetailScreenBase<SummaryData, Summary> & {
		readonly overviewData: unknown;
		readonly refreshOverview: () => void;
		readonly overviewRefreshStatus: ReactNode;
		readonly overview: MediaOverviewState<OverviewData>;
		readonly overviewLocators: readonly ManagedAssetLocator[];
		readonly Body: MediaDetailBodyRender<Summary, OverviewData>;
	},
) {
	const { compact, safeAreaTop } = useRyotViewport();
	const summaryResult = useRyotQuery(props.summaryQuery, { entityId: props.entityId });
	const { commit, settled } = useMediaEntitySettle(props.entityId);
	useEffect(() => {
		if (summaryResult.data !== undefined || props.overviewData !== undefined) {
			commit();
		}
	}, [commit, summaryResult.data, props.overviewData]);
	const state = props.mapSummary(summaryResult);
	const entityName = useEntityName();
	return (
		<PluginScreenFrame
			hideTitle
			title={state.status === "ready" ? entityName(state.summary) : null}
		>
			<ManagedAssetProvider assets={props.overviewLocators}>
				<props.Body
					state={state}
					compact={compact}
					entityId={props.entityId}
					overview={props.overview}
					safeAreaTop={safeAreaTop}
					refresh={summaryResult.refetch}
					settled={settled.get(props.entityId)}
					refreshOverview={props.refreshOverview}
					overviewRefreshStatus={props.overviewRefreshStatus}
					summaryRefreshStatus={<MediaRefreshStatus result={summaryResult} />}
				/>
			</ManagedAssetProvider>
		</PluginScreenFrame>
	);
}

const refreshNothing = () => undefined;

export type MediaDetailOverviewSource<OverviewData> =
	| { readonly fixed: MediaOverviewState<OverviewData> }
	| {
			readonly query: RyotQuery<{ readonly entityId: string }, OverviewData>;
			readonly assets: (overview: OverviewData) => readonly ManagedAssetLocator[];
	  };

/** The detail screen; a `fixed` overview has no query and never refetches. */
export function MediaDetailScreen<
	SummaryData,
	OverviewData,
	Summary extends MediaEntitySummaryValue,
>(
	props: MediaDetailScreenBase<SummaryData, Summary> & {
		readonly overview: MediaDetailOverviewSource<OverviewData>;
		readonly Body: MediaDetailBodyRender<Summary, OverviewData>;
	},
) {
	if ("query" in props.overview) {
		return (
			<MediaQueriedDetailScreen
				Body={props.Body}
				entityId={props.entityId}
				mapSummary={props.mapSummary}
				summaryQuery={props.summaryQuery}
				overviewQuery={props.overview.query}
				overviewAssets={props.overview.assets}
			/>
		);
	}
	return (
		<MediaDetailFrame
			Body={props.Body}
			overviewLocators={[]}
			overviewData={undefined}
			entityId={props.entityId}
			overviewRefreshStatus={null}
			mapSummary={props.mapSummary}
			overview={props.overview.fixed}
			refreshOverview={refreshNothing}
			summaryQuery={props.summaryQuery}
		/>
	);
}

export const mediaDetailPage = (Screen: (props: EntityRendererProps) => ReactNode) => () => {
	const location = usePluginLocation();
	if (location.kind !== "entity") {
		return null;
	}
	return <Screen entityId={location.entityId} entitySchemaSlug={location.entitySchemaSlug} />;
};
