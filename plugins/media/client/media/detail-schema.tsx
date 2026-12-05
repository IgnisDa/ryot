import type { EntitySettleReason } from "@ryot-app/plugin-client-sdk";
import type { EntityRendererProps } from "@ryot-app/plugin-client-sdk/plugin";
import type { LocalMessage } from "@ryot-app/plugin-kit/messages";
import type { TabOption } from "@ryot-app/plugin-ui-sdk";
import { createElement, type ReactNode } from "react";

import { type MediaCopy, type MediaText, useMediaMessages } from "../messages";
import type { MediaEntityRecipe } from "./detail-queries";
import { createMediaSummaryQuery } from "./detail-queries";
import {
	MediaDetailBody,
	type MediaDetailBodyInput,
	type MediaDetailOverviewSource,
	mediaDetailPage,
	MediaDetailScreen,
	type MediaStatusCopy,
} from "./detail-screen";
import type { MediaOverviewRelationsRender } from "./overview";
import type { MediaOverviewState } from "./overview-state";
import {
	type MediaEntitySummaryValue,
	type MediaSummaryArtwork,
	type MediaSummaryHeaderDetail,
	type MediaSummaryState,
	mediaSummaryStateMapper,
} from "./summary-state";

export type MediaSummaryResult<Summary> = {
	readonly summary: null | Summary;
	readonly entitySchemaSlug: null | string;
};

type MediaDetailTab<Panel extends string> = Panel | "overview" | "activity";

type MediaPanelInput = {
	readonly compact: boolean;
	readonly entityId: string;
	readonly safeAreaTop: number;
};

export const defineMediaDetailSchema = <
	Summary extends MediaEntitySummaryValue & {
		readonly collections: { readonly items: readonly { readonly id: string }[] };
	},
	Overview,
	Panel extends string = never,
>(parts: {
	readonly artwork: MediaSummaryArtwork;
	readonly overviewNoticeTitle: LocalMessage;
	readonly defaultTab: MediaDetailTab<Panel>;
	readonly overviewLoadingDetail: LocalMessage;
	readonly overview: MediaDetailOverviewSource<Overview>;
	readonly overviewIsEmpty: (overview: Overview) => boolean;
	readonly ActivityTab: (props: MediaPanelInput) => ReactNode;
	readonly overviewEmpty?: (text: MediaText) => MediaStatusCopy;
	readonly summaryVisible?: (summary: Summary) => readonly string[];
	readonly overviewRelations: MediaOverviewRelationsRender<Overview>;
	readonly summaryRecipe: MediaEntityRecipe<MediaSummaryResult<Summary>>;
	readonly tabs: (text: MediaText) => readonly TabOption<MediaDetailTab<Panel>>[];
	readonly header: (summary: Summary, copy: MediaCopy) => MediaSummaryHeaderDetail;
	readonly panels: (
		input: MediaDetailBodyInput<Summary, Overview>,
	) => Readonly<Record<Panel, ReactNode>>;
	readonly overviewTrailing?:
		undefined | ((input: { readonly summary: Summary; readonly compact: boolean }) => ReactNode);
}) => {
	const summaryQuery = createMediaSummaryQuery(parts.summaryRecipe, parts.summaryVisible);
	const summaryState = mediaSummaryStateMapper<MediaSummaryResult<Summary>, Summary>(
		({ summary }) => summary,
	);

	function ScreenBody(props: {
		readonly compact: boolean;
		readonly safeAreaTop: number;
		readonly refresh: () => void;
		readonly refreshOverview: () => void;
		readonly summaryRefreshStatus?: ReactNode;
		readonly overviewRefreshStatus?: ReactNode;
		readonly state: MediaSummaryState<Summary>;
		readonly overview: MediaOverviewState<Overview>;
		readonly settled: undefined | EntitySettleReason;
		readonly panels: Readonly<Record<Panel | "activity", ReactNode>>;
	}) {
		const text = useMediaMessages();
		return (
			<MediaDetailBody
				state={props.state}
				header={parts.header}
				overviewTab="overview"
				tabs={parts.tabs(text)}
				artwork={parts.artwork}
				compact={props.compact}
				settled={props.settled}
				refresh={props.refresh}
				tabContent={props.panels}
				overview={props.overview}
				defaultTab={parts.defaultTab}
				loading={summaryState.loading}
				safeAreaTop={props.safeAreaTop}
				overviewIsEmpty={parts.overviewIsEmpty}
				refreshOverview={props.refreshOverview}
				summaryError={summaryState.summaryError}
				overviewTrailing={parts.overviewTrailing}
				overviewEmpty={parts.overviewEmpty?.(text)}
				overviewRelations={parts.overviewRelations}
				overviewNoticeTitle={parts.overviewNoticeTitle}
				summaryRefreshStatus={props.summaryRefreshStatus}
				overviewRefreshStatus={props.overviewRefreshStatus}
				overviewLoadingDetail={parts.overviewLoadingDetail}
				summaryUnavailable={summaryState.summaryUnavailable}
			/>
		);
	}

	const DetailBody = (input: MediaDetailBodyInput<Summary, Overview>) => (
		<ScreenBody
			{...input}
			panels={{
				...parts.panels(input),
				activity: createElement(parts.ActivityTab, {
					compact: input.compact,
					entityId: input.entityId,
					safeAreaTop: input.safeAreaTop,
				}),
			}}
		/>
	);

	function Screen(props: EntityRendererProps) {
		return (
			<MediaDetailScreen
				Body={DetailBody}
				overview={parts.overview}
				entityId={props.entityId}
				summaryQuery={summaryQuery}
				mapSummary={summaryState.mapSummary}
			/>
		);
	}

	return {
		Screen,
		ScreenBody,
		summaryQuery,
		page: mediaDetailPage(Screen),
		mapSummary: summaryState.mapSummary,
		summaryError: summaryState.summaryError,
		summaryUnavailable: summaryState.summaryUnavailable,
	};
};
