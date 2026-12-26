import type { LocalMessage } from "@ryot-io/plugin-kit/messages";
import type { SelectedRowsSource } from "@ryot-io/plugin-kit/ryotql";
import type { EntityArtworkShape } from "@ryot-io/plugin-kit/schema";
import { createElement, type ReactNode } from "react";

import type { EpisodicLifecycleState } from "../../shared/lifecycle-expressions";
import type { MediaActivityProfile } from "../../shared/media-activity-profiles";
import type { MediaOverviewRows, MediaUnlinkedCreatorsOverview } from "../../shared/media-recipes";
import { type MediaCopy, type MediaText, useMediaCopy } from "../messages";
import {
	mediaActivityExpandLabel,
	mediaActivityRunLabel,
	type MediaActivitySegment,
} from "./activity-copy";
import { createMediaHistoryQuery, type MediaHistoryRecipe } from "./activity-history";
import type { MarkableTitle } from "./activity-log/title-mark";
import { MediaActivityEpisodeMenu } from "./activity-row-menu";
import {
	MediaActivityReviewDetail,
	type MediaActivityRowRender,
	MediaActivityRows,
} from "./activity-rows";
import { defineMediaActivityTab, MediaActivityRecord } from "./activity-tab";
import { mergeActivityRuns } from "./activity-timeline";
import { defineMediaCreditActions, type MediaCreditsRecipe } from "./credits";
import type { MediaEntityRecipe } from "./detail-queries";
import { createMediaEntityQuery } from "./detail-queries";
import { defineMediaDetailSchema, type MediaSummaryResult } from "./detail-schema";
import type { MediaOverviewSummarySection } from "./detail-screen";
import {
	defineMediaPresentationPair,
	type MediaSavedViewPresentationSubject,
	MediaTitleFacts,
} from "./entity-presentation";
import {
	type MediaEpisodicActivityCopy,
	mediaEpisodicActivityFigures,
	mediaEpisodicActivityRow,
	type MediaEpisodicActivityValue,
	mediaEpisodicActivityView,
	type MediaEpisodicCoverage,
	mediaEpisodicEpisodesAreCollapsed,
	type MediaEpisodicEpisodeValue,
	type MediaEpisodicFigureLabels,
	type MediaEpisodicHistoryEvent,
	mediaEpisodicMonthSummary,
	mediaEpisodicRangeSummary,
	type MediaEpisodicRow,
	mediaEpisodicRowLabel,
	type MediaEpisodicView,
	mergeEpisodicRuns,
} from "./episodic-activity-state";
import { MediaEpisodicCoverageStrip } from "./episodic-coverage";
import {
	type MediaCreditCopy,
	MediaOverviewRelations,
	type MediaOverviewRelationsRender,
} from "./overview";
import {
	mediaListLabel,
	mediaOverviewManagedAssets,
	mediaRelationsAreEmpty,
	mediaUnlinkedCreators,
} from "./overview-state";
import {
	mediaEpisodicAiredFact,
	mediaEpisodicLifecycleLabel,
	mediaReleaseLabel,
	type MediaSummaryFact,
	mediaSummaryHeaderDetail,
	type MediaSummaryValue,
} from "./summary-state";

type EpisodicCounts = {
	readonly airedEpisodes: number;
	readonly watchedEpisodes: number;
	readonly upcomingEpisodes: number;
	readonly inProgressEpisodes: number;
};

type EpisodicActivityValue<Origin> = MediaEpisodicActivityValue<Origin> & {
	readonly hasMoreActivities: boolean;
	readonly coverage: readonly { readonly id: string }[];
};

type MediaEpisodicPresentationValue = EpisodicCounts &
	MediaSavedViewPresentationSubject & {
		readonly publishDate: null | string;
		readonly publishYear: null | number;
		readonly state: EpisodicLifecycleState;
		readonly nextUp: { readonly items: readonly NonNullable<MarkableTitle["nextUp"]>[] };
	};

type MediaEpisodicSummaryValue = EpisodicCounts &
	MediaSummaryValue & {
		readonly ownedEpisodes: number;
		readonly totalEpisodes: null | number;
		readonly state: EpisodicLifecycleState;
		readonly nextUp: null | { readonly id: string };
		readonly collections: { readonly items: readonly { readonly id: string }[] };
	};

type MediaEpisodicSchemaDescriptor<
	Summary extends MediaEpisodicSummaryValue,
	Overview extends MediaOverviewRows & MediaUnlinkedCreatorsOverview,
	Presentation extends MediaEpisodicPresentationValue,
	Origin,
	Activity extends EpisodicActivityValue<Origin>,
> = {
	readonly aspect: EntityArtworkShape;
	readonly creditCopy: MediaCreditCopy;
	readonly logActivity: MediaActivityProfile;
	readonly episodeOrigin: (episode: Origin) => LocalMessage;
	readonly episodeOrder: (episode: Origin) => readonly number[];
	readonly coverage: (result: Activity) => MediaEpisodicCoverage;
	readonly overviewLeading?: MediaOverviewSummarySection<Summary>;
	readonly overviewTrailing?: MediaOverviewSummarySection<Summary>;
	readonly facts: (summary: Summary, copy: MediaCopy) => readonly MediaSummaryFact[];
	readonly presentationFacts: (data: Presentation, copy: MediaCopy) => readonly string[];
	readonly presentationDetail: (data: Presentation, copy: MediaCopy) => string | undefined;
	readonly activityCopy: (
		copy: MediaCopy,
	) => MediaEpisodicActivityCopy & {
		readonly recordLabel: string;
		readonly segment: MediaActivitySegment;
		readonly figures: MediaEpisodicFigureLabels;
	};
	readonly EpisodesTab: (props: {
		readonly compact: boolean;
		readonly entityId: string;
		readonly safeAreaTop: number;
		readonly logger: MediaActivityProfile;
		readonly summary: Summary | undefined;
	}) => ReactNode;
	readonly recipes: {
		readonly peopleRecipe: MediaCreditsRecipe;
		readonly companiesRecipe: MediaCreditsRecipe;
		readonly overviewRecipe: MediaEntityRecipe<Overview>;
		readonly activityRecipe: MediaEntityRecipe<Activity>;
		readonly presentationSource: SelectedRowsSource<Presentation>;
		readonly summaryRecipe: MediaEntityRecipe<MediaSummaryResult<Summary>>;
		readonly historyRecipe: MediaHistoryRecipe<
			MediaEpisodicHistoryEvent<Origin & MediaEpisodicEpisodeValue>
		>;
	};
};

const lifecycleLabel = (text: MediaText, media: { readonly state: EpisodicLifecycleState }) =>
	mediaEpisodicLifecycleLabel(text, media.state);

const overviewIsEmpty = (overview: MediaOverviewRows & MediaUnlinkedCreatorsOverview) =>
	mediaRelationsAreEmpty(overview, mediaUnlinkedCreators(overview));

export const defineEpisodicMediaSchema = <
	Summary extends MediaEpisodicSummaryValue,
	Overview extends MediaOverviewRows & MediaUnlinkedCreatorsOverview,
	Presentation extends MediaEpisodicPresentationValue,
	Origin,
	Activity extends EpisodicActivityValue<Origin>,
>(
	descriptor: MediaEpisodicSchemaDescriptor<Summary, Overview, Presentation, Origin, Activity>,
) => {
	const { recipes } = descriptor;

	const creditActions = defineMediaCreditActions(recipes);
	const overviewQuery = createMediaEntityQuery(
		(input) => recipes.overviewRecipe({ reference: input.reference }),
		(data) =>
			[...data.people.items, ...data.companies.items, ...data.recommendations.items].map(
				({ id }) => id,
			),
	);

	const activityQuery = createMediaEntityQuery(
		(input) => recipes.activityRecipe({ reference: input.reference }),
		(data) => [
			...data.coverage.map(({ id }) => id),
			...data.watchDays.map(({ episodeId }) => episodeId),
			...data.events.flatMap((event) => {
				if (event.kind === "episode") {
					return [event.episode.id];
				}
				if (event.kind === "season") {
					return [event.season.id];
				}
				if (event.kind === "collection") {
					return [event.collection.id];
				}
				return [];
			}),
		],
	);

	const activityView = (result: Activity) =>
		mediaEpisodicActivityView<Origin>({
			result,
			coverage: descriptor.coverage(result),
			episode: { order: descriptor.episodeOrder, origin: descriptor.episodeOrigin },
		});

	const activityRowLabel = (copy: MediaCopy, row: MediaEpisodicRow) =>
		mediaEpisodicRowLabel(copy, row, descriptor.activityCopy(copy));

	const activityRender = (copy: MediaCopy): MediaActivityRowRender<MediaEpisodicRow> => ({
		rowLabel: (row) => activityRowLabel(copy, row),
		segment: descriptor.activityCopy(copy).segment,
		monthSummary: (rows) => mediaEpisodicMonthSummary(copy.text, rows),
		rowSource: (row) =>
			row.type === "watch" || row.type === "progress"
				? mediaListLabel(copy.formatters, row.sources)
				: undefined,
		rowRun: (row) =>
			(row.type === "progress" || row.type === "watch") && row.run !== undefined
				? mediaActivityRunLabel(copy, row.run)
				: undefined,
		rowBody: (row) => {
			if (row.type === "watch") {
				return <EpisodicWatchBody row={row} />;
			}
			return row.type === "review" ? <MediaActivityReviewDetail row={row} /> : null;
		},
		rowExpand: (row) =>
			row.type === "watch" && mediaEpisodicEpisodesAreCollapsed(row.episodes)
				? {
						content: <EpisodicEpisodeList row={row} />,
						label: (expanded) =>
							mediaActivityExpandLabel(copy.text, { expanded, count: row.episodes.length }),
					}
				: undefined,
	});

	function ActivityRecord(props: {
		readonly compact: boolean;
		readonly history?: ReactNode;
		readonly view: MediaEpisodicView;
	}) {
		const { view } = props;
		const copy = useMediaCopy();
		const activityCopy = descriptor.activityCopy(copy);
		return (
			<MediaActivityRecord
				history={props.history}
				compact={props.compact}
				timeline={view.timeline}
				render={activityRender(copy)}
				recordLabel={activityCopy.recordLabel}
				partial={view.summary.span?.bound === "partial"}
				aside={<MediaEpisodicCoverageStrip rows={view.coverage} />}
				figures={mediaEpisodicActivityFigures(copy, view.summary, activityCopy.figures)}
			/>
		);
	}

	function ActivityHistoryRows(props: {
		readonly compact: boolean;
		readonly events: readonly MediaEpisodicHistoryEvent<Origin & MediaEpisodicEpisodeValue>[];
	}) {
		const copy = useMediaCopy();
		return (
			<MediaActivityRows
				compact={props.compact}
				render={activityRender(copy)}
				rows={mergeActivityRuns(
					props.events.map((event) =>
						mediaEpisodicActivityRow(event, {
							order: descriptor.episodeOrder,
							origin: descriptor.episodeOrigin,
						}),
					),
					mergeEpisodicRuns,
				)}
			/>
		);
	}

	const { Activity, ActivityTab, mapActivity } = defineMediaActivityTab({
		view: activityView,
		query: activityQuery,
		Record: ActivityRecord,
		emptyAction: descriptor.logActivity,
		hasMoreActivities: (result) => result.hasMoreActivities,
		renderHistory: (events, compact) => <ActivityHistoryRows events={events} compact={compact} />,
		historyQuery: createMediaHistoryQuery(recipes.historyRecipe, (events) =>
			events.flatMap((event) => {
				if (event.kind === "episode") {
					return [event.episode.id];
				}
				if (event.kind === "season") {
					return [event.season.id];
				}
				return event.kind === "collection" ? [event.collection.id] : [];
			}),
		),
	});

	const header = (summary: Summary, copy: MediaCopy) =>
		mediaSummaryHeaderDetail({
			logActivity: descriptor.logActivity,
			facts: (value: Summary) =>
				[
					...descriptor.facts(value, copy),
					mediaEpisodicAiredFact(copy.text, value),
					value.ownedEpisodes === 0
						? undefined
						: {
								icon: "box" as const,
								label: copy.text("ownership.episodes-with-copies"),
								value: copy.formatters.number().format(value.ownedEpisodes),
							},
				].filter((fact) => fact !== undefined),
		})(summary, copy);

	const overviewRelations: MediaOverviewRelationsRender<Overview> = ({
		compact,
		entityId,
		overview,
		safeAreaTop,
	}) => (
		<MediaOverviewRelations
			compact={compact}
			overview={overview}
			aspect={descriptor.aspect}
			copy={descriptor.creditCopy}
			unlinked={mediaUnlinkedCreators(overview)}
			{...creditActions({
				compact,
				entityId,
				safeAreaTop,
				copy: descriptor.creditCopy,
				unlinked: mediaUnlinkedCreators(overview),
			})}
		/>
	);

	const screen = defineMediaDetailSchema<Summary, Overview, "episodes">({
		header,
		ActivityTab,
		overviewIsEmpty,
		overviewRelations,
		defaultTab: "overview",
		containerTab: "episodes",
		summaryRecipe: recipes.summaryRecipe,
		artwork: { aspect: descriptor.aspect },
		overviewLeading: descriptor.overviewLeading,
		overviewTrailing: descriptor.overviewTrailing,
		overviewNoticeTitle: descriptor.creditCopy.notice,
		summaryVisible: ({ nextUp }) => (nextUp === null ? [] : [nextUp.id]),
		overview: { query: overviewQuery, assets: mediaOverviewManagedAssets },
		tabs: (text) => [
			{ value: "overview", label: text("tabs.overview") },
			{ value: "episodes", label: text("property.episodes") },
			{ value: "activity", label: text("browse.field.activity") },
		],
		panels: (input) => ({
			episodes: createElement(descriptor.EpisodesTab, {
				compact: input.compact,
				entityId: input.entityId,
				logger: descriptor.logActivity,
				safeAreaTop: input.safeAreaTop,
				summary: input.state.status === "ready" ? input.state.summary : undefined,
			}),
		}),
	});

	function Facts(props: { readonly compact: boolean; readonly data: Presentation }) {
		const { data } = props;
		const copy = useMediaCopy();
		const { text } = copy;
		const release = mediaReleaseLabel(data);
		const detail = descriptor.presentationDetail(data, copy);
		return (
			<MediaTitleFacts
				detail={detail}
				release={release}
				compact={props.compact}
				facts={descriptor.presentationFacts(data, copy)}
				status={{ label: lifecycleLabel(text, data), tracked: data.state !== "untracked" }}
			/>
		);
	}

	const presentations = defineMediaPresentationPair({
		Facts,
		aspect: descriptor.aspect,
		logger: descriptor.logActivity,
		source: () => recipes.presentationSource,
		markable: (data) => ({ ...data, nextUp: data.nextUp.items[0] ?? null }),
	});

	return {
		...screen,
		...presentations,
		Activity,
		mapActivity,
		ActivityTab,
		activityView,
		overviewQuery,
		activityQuery,
		lifecycleLabel,
		overviewIsEmpty,
		activityRowLabel,
		overviewRelations,
	};
};

function EpisodicWatchBody(props: { readonly row: Extract<MediaEpisodicRow, { type: "watch" }> }) {
	const { episodes } = props.row;
	const copy = useMediaCopy();
	if (episodes.length === 1) {
		return null;
	}
	if (mediaEpisodicEpisodesAreCollapsed(episodes)) {
		return (
			<p className="text-label text-text-muted">{mediaEpisodicRangeSummary(copy, episodes)}</p>
		);
	}
	return <EpisodicEpisodeList row={props.row} />;
}

function EpisodicEpisodeList(props: {
	readonly row: Extract<MediaEpisodicRow, { type: "watch" }>;
}) {
	const { local } = useMediaCopy();
	return (
		<div className="flex flex-col gap-0.5">
			{props.row.episodes.map((episode) => (
				<div key={episode.id} className="flex items-center gap-2">
					<p className="w-14 text-micro text-text-muted">{local(episode.origin)}</p>
					<p className="line-clamp-1 min-w-0 flex-1 text-label text-text-muted">{episode.name}</p>
					<MediaActivityEpisodeMenu row={props.row} episodeId={episode.id} />
				</div>
			))}
		</div>
	);
}
