import type { LocalMessage } from "@ryot-app/plugin-client-sdk";
import type { Formatters } from "@ryot-app/plugin-client-sdk/react";
import { collectManagedAssetLocators } from "@ryot-app/plugin-client-sdk/react";
import type { SelectedRowsSource } from "@ryot-app/plugin-client-sdk/ryotql";
import type { ReactNode } from "react";

import { sameMediaPosition } from "../../shared/consumption";
import type { MediaLifecycleState } from "../../shared/lifecycle-expressions";
import type {
	MediaFlatActivityEvent,
	MediaUnlinkedCreatorsOverview,
} from "../../shared/media-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { type MediaCopy, type MediaText, useMediaCopy } from "../messages";
import {
	mediaActivityRunLabel,
	type MediaFlatActivityCopy,
	mediaPositionLabel,
} from "./activity-copy";
import { mediaActivityDetailsLabel } from "./activity-details";
import { createMediaHistoryQuery, type MediaHistoryRecipe } from "./activity-history";
import type { MediaActivityLogger } from "./activity-log/state";
import {
	MediaActivityReviewDetail,
	type MediaActivityRowRender,
	MediaActivityRows,
} from "./activity-rows";
import { defineMediaActivityTab, MediaActivityRecord } from "./activity-tab";
import { mediaCollectionRowLabel, mergeActivityRuns } from "./activity-timeline";
import { defineMediaCreditActions, type MediaCreditsRecipe } from "./credits";
import type { MediaEntityRecipe } from "./detail-queries";
import { createMediaEntityQuery } from "./detail-queries";
import { defineMediaDetailSchema, type MediaSummaryResult } from "./detail-schema";
import {
	defineMediaPresentationPair,
	type MediaArtworkAspect,
	type MediaSavedViewPresentationSubject,
	MediaTitleFacts,
} from "./entity-presentation";
import { MediaEntityRailSection } from "./entity-rail";
import {
	mediaFlatActivityFigures,
	type MediaFlatActivityProgressRow,
	type MediaFlatActivityRow,
	mediaFlatActivityRow,
	type MediaFlatActivitySummary,
	type MediaFlatActivityView,
	mediaFlatActivityView,
	mergeFlatRuns,
} from "./flat-activity-state";
import {
	type MediaGroupOverview,
	mediaGroupOverviewIsEmpty,
	mediaGroupOverviewManagedAssets,
	MediaPartOfSection,
} from "./group-section";
import {
	type MediaCreditCopy,
	MediaOverviewRelations,
	type MediaOverviewRelationsRender,
} from "./overview";
import { mediaUnlinkedCreators } from "./overview-state";
import {
	mediaFlatLifecycleLabel,
	mediaReleaseLabel,
	type MediaSummaryFact,
	mediaSummaryHeaderDetail,
	type MediaSummaryValue,
} from "./summary-state";

type FlatReviewSubject = { readonly on: "media" };

const REVIEW_SUBJECT: FlatReviewSubject = { on: "media" };

export type MediaFlatSchemaRow<Extra = unknown> = MediaFlatActivityRow<FlatReviewSubject, Extra>;

export type MediaFlatSchemaActivityView<Extra = unknown> = MediaFlatActivityView<
	FlatReviewSubject,
	Extra
>;

export type MediaFlatActivityResult<Extra = unknown> = {
	readonly truncated: boolean;
	readonly completionCount: number;
	readonly unknownAmountCount: number;
	readonly consumedAmount: null | number;
	readonly events: readonly MediaFlatActivityEvent<Extra>[];
	readonly consumptionProcessing: "ready" | "failed" | "pending";
};

export type MediaOverviewRail = {
	readonly key: string;
	/** A plain string is provider text, shown as written. */
	readonly title: string | LocalMessage;
	readonly items: readonly (MediaSavedViewPresentationSubject & {
		readonly isInMediaLibrary: boolean;
	})[];
	/** Opens the whole list when the rail shows only its first page. */
	readonly action?:
		| undefined
		| ((context: {
				readonly compact: boolean;
				readonly entityId: string;
				readonly safeAreaTop: number;
		  }) => ReactNode);
};

export type MediaFlatSchemaDescriptor<
	Summary extends FlatSummary,
	Overview extends MediaGroupOverview & MediaUnlinkedCreatorsOverview,
	Presentation extends FlatPresentation,
	Extra = unknown,
> = {
	readonly aspect: MediaArtworkAspect;
	readonly creditCopy: MediaCreditCopy;
	readonly logActivity: MediaActivityLogger;
	readonly overviewLoadingDetail: LocalMessage;
	readonly group?: { readonly actionLabel: LocalMessage };
	readonly activityCopy: (copy: MediaCopy) => MediaFlatActivityCopy<Extra>;
	readonly overviewRails?: (overview: Overview) => readonly MediaOverviewRail[];
	readonly facts: (summary: Summary, copy: MediaCopy) => readonly MediaSummaryFact[];
	readonly presentationFacts: (data: Presentation, copy: MediaCopy) => readonly string[];
	readonly overviewTrailing?: (input: {
		readonly summary: Summary;
		readonly compact: boolean;
	}) => ReactNode;
	readonly measureFigure: {
		readonly label: LocalMessage;
		readonly value: (formatters: Formatters, amount: MediaFlatActivitySummary["amount"]) => string;
	};
	readonly recipes: {
		readonly peopleRecipe: MediaCreditsRecipe;
		readonly companiesRecipe: MediaCreditsRecipe;
		readonly overviewRecipe: MediaEntityRecipe<Overview>;
		readonly presentationSource: SelectedRowsSource<Presentation>;
		readonly summaryRecipe: MediaEntityRecipe<MediaSummaryResult<Summary>>;
		readonly historyRecipe: MediaHistoryRecipe<MediaFlatActivityEvent<NoInfer<Extra>>>;
		readonly activityRecipe: MediaEntityRecipe<MediaFlatActivityResult<NoInfer<Extra>>>;
	};
};

type FlatSummary = MediaSummaryValue & {
	readonly state: MediaLifecycleState;
	readonly progressPercent: null | number;
	readonly collections: { readonly items: readonly { readonly id: string }[] };
};

type FlatPresentation = MediaSavedViewPresentationSubject & {
	readonly state: MediaLifecycleState;
	readonly publishDate: null | string;
	readonly publishYear: null | number;
	readonly progressPercent: null | number;
};

const lifecycleLabel = (text: MediaText, media: { readonly state: MediaLifecycleState }) =>
	mediaFlatLifecycleLabel(text, media.state);

const summaryProgress = (summary: FlatSummary) =>
	summary.state === "in_progress" && summary.progressPercent !== null
		? { percent: summary.progressPercent }
		: undefined;

export const defineFlatMediaSchema = <
	Summary extends FlatSummary,
	Overview extends MediaGroupOverview & MediaUnlinkedCreatorsOverview,
	Presentation extends FlatPresentation,
	Extra = unknown,
>(
	descriptor: MediaFlatSchemaDescriptor<Summary, Overview, Presentation, Extra>,
) => {
	const { recipes } = descriptor;

	const creditActions = defineMediaCreditActions(recipes);
	const railsOf = (overview: Overview) => descriptor.overviewRails?.(overview) ?? [];

	const overviewIsEmpty = (overview: Overview) =>
		mediaGroupOverviewIsEmpty(overview, mediaUnlinkedCreators(overview)) &&
		railsOf(overview).every((rail) => rail.items.length === 0);

	const overviewManagedAssets = (overview: Overview) =>
		collectManagedAssetLocators([
			...mediaGroupOverviewManagedAssets(overview),
			...railsOf(overview).flatMap((rail) => rail.items.map((item) => item.image ?? undefined)),
		]);

	const overviewQuery = createMediaEntityQuery(
		(input) => recipes.overviewRecipe({ reference: input.reference }),
		(data) =>
			[
				...data.people.items,
				...data.companies.items,
				...data.recommendations.items,
				...(data.group?.members.items ?? []),
				...railsOf(data).flatMap((rail) => rail.items),
			].map(({ id }) => id),
	);

	const activityQuery = createMediaEntityQuery(
		(input) => recipes.activityRecipe({ reference: input.reference }),
		(data) =>
			data.events.flatMap((event) => (event.kind === "collection" ? [event.collection.id] : [])),
	);

	const sameProgressTarget = (
		current: MediaFlatActivityProgressRow<Extra>,
		next: MediaFlatActivityProgressRow<Extra>,
	) =>
		current.position === null || next.position === null
			? current.position === next.position
			: sameMediaPosition(current.position, next.position);

	const mergeRuns = mergeFlatRuns<FlatReviewSubject, Extra>(sameProgressTarget);

	const activityView = (result: MediaFlatActivityResult<Extra>) =>
		mediaFlatActivityView({
			merge: mergeRuns,
			events: result.events,
			subject: REVIEW_SUBJECT,
			truncated: result.truncated,
			completions: result.completionCount,
			processing: result.consumptionProcessing,
			amount: { total: result.consumedAmount ?? 0, missing: result.unknownAmountCount },
		});

	const activityRowLabel = (copy: MediaCopy, row: MediaFlatSchemaRow<Extra>): string => {
		const { text } = copy;
		const activityCopy = descriptor.activityCopy(copy);
		if (row.type === "item") {
			return row.item === null
				? text("event-schema.item-complete.name")
				: activityCopy.itemLabel(row.item);
		}
		if (row.type === "completion") {
			return activityCopy.rowLabels.completion;
		}
		if (row.type === "collection") {
			return mediaCollectionRowLabel(text, row);
		}
		if (row.type === "media-library") {
			return activityCopy.libraryLabel;
		}
		if (row.type === "beat") {
			return row.beat === "backlog" ? text("activity.beat-backlog") : activityCopy.beats[row.beat];
		}
		if (row.type === "progress") {
			return row.position === null
				? activityCopy.rowLabels.progress(row.percent, row.extra)
				: mediaPositionLabel(text, row.position);
		}
		if (row.type === "snapshot") {
			return activityCopy.snapshot.label;
		}
		return row.position !== undefined
			? text("activity.row-with-position", {
					label: activityCopy.rowLabels.review,
					position: mediaPositionLabel(text, row.position),
				})
			: activityCopy.rowLabels.review;
	};

	const activityRender = (copy: MediaCopy): MediaActivityRowRender<MediaFlatSchemaRow<Extra>> => ({
		rowLabel: (row) => activityRowLabel(copy, row),
		segment: descriptor.activityCopy(copy).segment,
		rowRun: (row) =>
			(row.type === "progress" || row.type === "completion") && row.run !== undefined
				? mediaActivityRunLabel(copy, row.run)
				: undefined,
		rowSource: (row) =>
			row.type === "progress" || row.type === "completion" || row.type === "beat"
				? mediaActivityDetailsLabel(copy, row.events[0]?.properties ?? {})
				: undefined,
		rowBody: (row) => {
			if (row.type === "review") {
				return <MediaActivityReviewDetail row={row} />;
			}
			if (row.type === "snapshot") {
				const detail = descriptor.activityCopy(copy).snapshot.detail(row.extra);
				return detail === undefined ? null : (
					<p className="text-micro text-text-subtle">{detail}</p>
				);
			}
			return null;
		},
	});

	function ActivityRecord(props: {
		readonly compact: boolean;
		readonly history?: ReactNode;
		readonly view: MediaFlatSchemaActivityView<Extra>;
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
				partial={view.summary.span.bound === "partial"}
				figures={mediaFlatActivityFigures(copy, view.summary, {
					measure: descriptor.measureFigure,
					completions: activityCopy.completionsLabel,
				})}
			/>
		);
	}

	function ActivityHistoryRows(props: {
		readonly compact: boolean;
		readonly events: readonly MediaFlatActivityEvent<Extra>[];
	}) {
		const copy = useMediaCopy();
		return (
			<MediaActivityRows
				compact={props.compact}
				render={activityRender(copy)}
				rows={mergeActivityRuns(
					props.events.map((event) => mediaFlatActivityRow(event, REVIEW_SUBJECT)),
					mergeRuns,
				)}
			/>
		);
	}

	const { Activity, ActivityTab, mapActivity } = defineMediaActivityTab({
		view: activityView,
		query: activityQuery,
		Record: ActivityRecord,
		copy: descriptor.activityCopy,
		emptyAction: descriptor.logActivity,
		hasMoreActivities: (result) => result.truncated,
		renderHistory: (events, compact) => <ActivityHistoryRows events={events} compact={compact} />,
		historyQuery: createMediaHistoryQuery(recipes.historyRecipe, (events) =>
			events.flatMap((event) => (event.kind === "collection" ? [event.collection.id] : [])),
		),
	});

	const header = mediaSummaryHeaderDetail({
		facts: descriptor.facts,
		progress: summaryProgress,
		logActivity: descriptor.logActivity,
	});

	const overviewRelations: MediaOverviewRelationsRender<Overview> = ({
		compact,
		entityId,
		overview,
		safeAreaTop,
	}) => {
		const groupCopy = descriptor.group;
		const group = groupCopy === undefined ? null : (overview.group ?? null);
		const unlinked = mediaUnlinkedCreators(overview);
		return (
			<MediaOverviewRelations
				compact={compact}
				overview={overview}
				unlinked={unlinked}
				aspect={descriptor.aspect}
				copy={descriptor.creditCopy}
				{...creditActions({
					compact,
					entityId,
					unlinked,
					safeAreaTop,
					copy: descriptor.creditCopy,
				})}
				trailing={
					<>
						{group === null || groupCopy === undefined ? null : (
							<MediaPartOfSection
								group={group}
								compact={compact}
								aspect={descriptor.aspect}
								actionLabel={groupCopy.actionLabel}
								title={catalogMessage("group.part-of", { name: group.name })}
							/>
						)}
						{railsOf(overview).map((rail) => (
							<MediaEntityRailSection
								key={rail.key}
								compact={compact}
								items={rail.items}
								title={rail.title}
								aspect={() => descriptor.aspect}
								action={rail.action?.({ compact, entityId, safeAreaTop })}
							/>
						))}
					</>
				}
			/>
		);
	};

	const screen = defineMediaDetailSchema<Summary, Overview>({
		header,
		ActivityTab,
		overviewIsEmpty,
		overviewRelations,
		panels: () => ({}),
		defaultTab: "overview",
		summaryRecipe: recipes.summaryRecipe,
		artwork: { aspect: descriptor.aspect },
		overviewTrailing: descriptor.overviewTrailing,
		overviewNoticeTitle: descriptor.creditCopy.notice,
		overviewLoadingDetail: descriptor.overviewLoadingDetail,
		overview: { query: overviewQuery, assets: overviewManagedAssets },
		tabs: (text) => [
			{ value: "overview", label: text("tabs.overview") },
			{ value: "activity", label: text("browse.field.activity") },
		],
	});

	function Facts(props: { readonly compact: boolean; readonly data: Presentation }) {
		const { data } = props;
		const copy = useMediaCopy();
		const release = mediaReleaseLabel(data);
		const progress =
			data.state === "in_progress" && data.progressPercent !== null
				? descriptor.activityCopy(copy).progressLabel(data.progressPercent)
				: undefined;
		return (
			<MediaTitleFacts
				release={release}
				detail={progress}
				compact={props.compact}
				status={lifecycleLabel(copy.text, data)}
				facts={descriptor.presentationFacts(data, copy)}
			/>
		);
	}

	const presentations = defineMediaPresentationPair({
		Facts,
		aspect: descriptor.aspect,
		source: recipes.presentationSource,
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
		summaryProgress,
		overviewIsEmpty,
		activityRowLabel,
		overviewRelations,
		overviewManagedAssets,
	};
};
