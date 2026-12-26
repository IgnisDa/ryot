import { collectManagedAssetLocators, createRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import type { Recipe, SelectedRowsSource } from "@ryot-io/plugin-kit/ryotql";
import type {
	EntityArtworkShape,
	EntitySyncState,
	PluginIdentityReference,
} from "@ryot-io/plugin-kit/schema";
import { fieldSyncState } from "@ryot-io/plugin-ui-sdk/sync";
import clsx from "clsx";
import { createElement, type ReactNode } from "react";

import type { ActivityVerb } from "../../shared/media-activity-profiles";
import type {
	MediaReviewActivityEvent,
	MediaReviewActivityResult,
} from "../../shared/media-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import type { mediaGroupParameters } from "../../shared/query-parameters";
import {
	type MediaCopy,
	type MediaGroupMemberUnit,
	type MediaReviewKind,
	type MediaText,
	useMediaMessages,
} from "../messages";
import type { MediaHistoryRecipe } from "./activity-history";
import { defineMediaCreditActions, type MediaCreditsRecipe } from "./credits";
import { type MediaCursorPage, mediaCursorPageError } from "./cursor-page-state";
import { MediaCursorPages, type MediaCursorPagesCopy } from "./cursor-pages";
import type { MediaEntityRecipe } from "./detail-queries";
import { createMediaEntityQuery } from "./detail-queries";
import { defineMediaDetailSchema, type MediaSummaryResult } from "./detail-schema";
import {
	defineMediaPresentationPair,
	type MediaPresentationViewData,
	type MediaSavedViewPresentationSubject,
} from "./entity-presentation";
import { watchEntityItems } from "./entity-watch";
import {
	MediaCreditColumns,
	type MediaCreditCopy,
	type MediaOverviewRelationsRender,
} from "./overview";
import { type MediaCompany, mediaCreditAssets, type MediaCreditPerson } from "./overview-state";
import { defineMediaReviewActivityTab } from "./review-activity-tab";
import {
	mediaCountFact,
	mediaCountLabels,
	type MediaEntitySummaryValue,
	mediaSourceLinks,
	type MediaStatusTone,
	type MediaSummaryHeaderDetail,
} from "./summary-state";

const MEMBER_PAGE_LIMIT = 20;
type GroupOverview<Overview> = Overview | undefined;

type MediaGroupOverviewRecipe<Overview> = MediaEntityRecipe<Overview>;

type GroupPresentation = GroupProgress & MediaSavedViewPresentationSubject;
type GroupProgress = {
	readonly memberCount: number;
	readonly parts: null | number;
	readonly completedMemberCount: number;
};

type GroupMember = MediaSavedViewPresentationSubject & {
	readonly position: null | number;
	readonly isInMediaLibrary: boolean;
};

type GroupCredits = {
	readonly companies: { readonly items: readonly MediaCompany[] };
	readonly people: { readonly items: readonly MediaCreditPerson[] };
};

type GroupSummary = GroupProgress &
	MediaEntitySummaryValue & {
		readonly sourceUrl: null | string;
		readonly collections: { readonly items: readonly { readonly id: string }[] };
	};

type MediaGroupSchemaRecipes<Summary, Presentation, Member> = {
	readonly peopleRecipe: MediaCreditsRecipe;
	readonly companiesRecipe: MediaCreditsRecipe;
	readonly presentationSource: SelectedRowsSource<Presentation>;
	readonly historyRecipe: MediaHistoryRecipe<MediaReviewActivityEvent>;
	readonly activityRecipe: MediaEntityRecipe<MediaReviewActivityResult>;
	readonly summaryRecipe: MediaEntityRecipe<MediaSummaryResult<Summary>>;
	readonly membersRecipe: (input: {
		readonly reference: PluginIdentityReference;
	}) => Recipe<MediaCursorPage<Member>, typeof mediaGroupParameters.schema>;
};
type MediaGroupSchemaDescriptor<
	Summary extends GroupSummary,
	Presentation extends GroupPresentation,
	Member extends GroupMember,
	Overview extends GroupCredits,
> = {
	readonly kind: MediaReviewKind;
	readonly aspect: EntityArtworkShape;
	readonly members: { readonly verb: ActivityVerb; readonly unit: MediaGroupMemberUnit };
	readonly member: {
		readonly RowContent: (props: {
			readonly compact: boolean;
			readonly entityId: string;
			readonly position?: string | undefined;
			readonly isInMediaLibrary?: boolean | undefined;
			readonly data: MediaPresentationViewData<NoInfer<Member>>;
		}) => ReactNode;
	};
} & (
	| {
			readonly creditCopy?: undefined;
			readonly recipes: { readonly overviewRecipe?: undefined } & MediaGroupSchemaRecipes<
				Summary,
				Presentation,
				Member
			>;
	  }
	| {
			readonly creditCopy: MediaCreditCopy;
			readonly recipes: MediaGroupSchemaRecipes<Summary, Presentation, Member> & {
				readonly overviewRecipe: MediaGroupOverviewRecipe<Overview>;
			};
	  }
);

/** How many parts the series has: its provider may know of more than the server has fetched. */
const groupTotal = ({ parts, memberCount }: GroupProgress) => Math.max(parts ?? 0, memberCount);

const groupProgressLabel = (
	text: MediaText,
	progress: GroupProgress & EntitySyncState,
	verb: ActivityVerb,
) =>
	fieldSyncState(progress.parts, progress) === "pending" || groupTotal(progress) === 0
		? undefined
		: text("group.progress", {
				verb,
				total: groupTotal(progress),
				completed: progress.completedMemberCount,
			});

const groupProgressTone = (progress: GroupProgress): MediaStatusTone =>
	progress.completedMemberCount === groupTotal(progress) ? "success" : "neutral";

const memberAssets = (items: readonly MediaSavedViewPresentationSubject[]) =>
	collectManagedAssetLocators(items.map(({ image }) => image ?? undefined));

const groupCreditsAreEmpty = <Overview extends GroupCredits>(overview: GroupOverview<Overview>) =>
	overview === undefined ||
	(overview.people.items.length === 0 && overview.companies.items.length === 0);

export const defineGroupMediaSchema = <
	Summary extends GroupSummary,
	Presentation extends GroupPresentation,
	Member extends GroupMember,
	Overview extends GroupCredits,
>(
	descriptor: MediaGroupSchemaDescriptor<Summary, Presentation, Member, Overview>,
) => {
	const { kind, members, recipes } = descriptor;
	const MemberRow = descriptor.member.RowContent;
	const creditCopy = descriptor.creditCopy;
	const overviewRecipe = recipes.overviewRecipe;
	const creditActions = defineMediaCreditActions(recipes);
	const overviewQuery =
		overviewRecipe === undefined
			? undefined
			: createMediaEntityQuery(overviewRecipe, (data) =>
					[...data.people.items, ...data.companies.items].map(({ id }) => id),
				);

	const membersQuery = createRyotQuery<
		{ readonly entityId: string; readonly after: null | string },
		MediaCursorPage<Member>
	>(
		({ input, client }) =>
			client.data.query(
				recipes.membersRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
				{ groupId: input.entityId },
				{ pages: { members: { limit: MEMBER_PAGE_LIMIT, after: input.after ?? undefined } } },
			),
		{ entityWatch: watchEntityItems },
	);

	const { Activity, ActivityTab, mapActivity, activityQuery } = defineMediaReviewActivityTab({
		kind,
		historyRecipe: recipes.historyRecipe,
		activityRecipe: recipes.activityRecipe,
	});

	const header = (summary: Summary, copy: MediaCopy): MediaSummaryHeaderDetail => {
		const { text } = copy;
		const status = groupProgressLabel(text, summary, members.verb);
		return {
			tags: [],
			identityDetail: undefined,
			links: mediaSourceLinks(copy, summary),
			facts: [mediaCountFact(text, summary.parts, members.unit)].filter(
				(fact) => fact !== undefined,
			),
			rail: {
				logActivity: undefined,
				status:
					status === undefined
						? undefined
						: {
								label: status,
								tone: groupProgressTone(summary),
								progress: {
									position: null,
									positionTotal: null,
									progressPercent: (summary.completedMemberCount / groupTotal(summary)) * 100,
								},
							},
			},
		};
	};

	const membersCopy = (text: MediaText): MediaCursorPagesCopy => ({
		error: mediaCursorPageError(text, members.unit),
		empty: text("group.members-empty", { unit: members.unit }),
		loading: { title: text("group.members-loading", { unit: members.unit }) },
	});

	function MembersTab(props: { readonly compact: boolean; readonly entityId: string }) {
		const text = useMediaMessages();
		return (
			<div className={clsx("flex flex-col", props.compact ? "gap-5 pt-6" : "gap-6 pt-8")}>
				<MediaCursorPages
					query={membersQuery}
					key={props.entityId}
					assets={memberAssets}
					copy={membersCopy(text)}
					input={{ entityId: props.entityId }}
					getPageInput={(input, after) => ({ ...input, after })}
					renderItems={(items) => {
						const batchAssets = memberAssets(items);
						return (
							<div>
								{items.map((item) => (
									<MemberRow
										key={item.id}
										entityId={item.id}
										compact={props.compact}
										data={{ ...item, batchAssets }}
										isInMediaLibrary={item.isInMediaLibrary}
										position={item.position === null ? undefined : String(item.position)}
									/>
								))}
							</div>
						);
					}}
				/>
			</div>
		);
	}

	const overviewRelations: MediaOverviewRelationsRender<GroupOverview<Overview>> = ({
		compact,
		entityId,
		overview,
		safeAreaTop,
	}) =>
		creditCopy === undefined || overview === undefined ? null : (
			<MediaCreditColumns
				copy={creditCopy}
				compact={compact}
				people={overview.people.items}
				companies={overview.companies.items}
				{...creditActions({ compact, entityId, safeAreaTop, copy: creditCopy })}
			/>
		);

	const screen = defineMediaDetailSchema<Summary, GroupOverview<Overview>, "members">({
		header,
		ActivityTab,
		overviewRelations,
		defaultTab: "members",
		summaryRecipe: recipes.summaryRecipe,
		overviewIsEmpty: groupCreditsAreEmpty,
		artwork: { aspect: descriptor.aspect },
		overviewEmpty: (text) => ({ title: text("group.overview-empty") }),
		overviewNoticeTitle: creditCopy?.notice ?? catalogMessage("property.images"),
		panels: (input) => ({
			members: createElement(MembersTab, { compact: input.compact, entityId: input.entityId }),
		}),
		tabs: (text) => [
			{ value: "members", label: text("group.tab", { unit: members.unit }) },
			{ value: "overview", label: text("tabs.overview") },
			{ value: "activity", label: text("browse.field.activity") },
		],
		overview:
			overviewQuery === undefined
				? { fixed: { status: "ready", overview: undefined } }
				: {
						query: overviewQuery,
						assets: (overview) =>
							overview === undefined
								? []
								: collectManagedAssetLocators(mediaCreditAssets(overview)),
					},
	});

	function Facts(props: { readonly compact: boolean; readonly data: Presentation }) {
		const { data } = props;
		const text = useMediaMessages();
		const progress = groupProgressLabel(text, data, members.verb);
		return (
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-text-muted">
				{mediaCountLabels(text, data.parts, members.unit).map((fact) => (
					<span key={fact}>{fact}</span>
				))}
				{progress === undefined ? null : (
					<span className="font-medium text-accent-text">{progress}</span>
				)}
			</div>
		);
	}

	const presentations = defineMediaPresentationPair({
		Facts,
		aspect: descriptor.aspect,
		source: () => recipes.presentationSource,
	});

	return {
		...screen,
		...presentations,
		Activity,
		MembersTab,
		mapActivity,
		ActivityTab,
		membersQuery,
		overviewQuery,
		activityQuery,
	};
};
