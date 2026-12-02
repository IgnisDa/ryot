import type { PluginIdentityReference } from "@ryot-app/plugin-client-sdk/plugin";
import type { Recipe } from "@ryot-app/plugin-client-sdk/ryotql";

import type { creatorCreditParameters, MediaCreatorCredit } from "../../shared/creator-recipes";
import type {
	MediaReviewActivityEvent,
	MediaReviewActivityResult,
} from "../../shared/media-recipes";
import type { MediaCreatorCreditSlug } from "../../shared/media-schema-slugs";
import { catalogMessage } from "../../shared/messages.generated";
import type { MediaCopy, MediaReviewKind } from "../messages";
import type { MediaHistoryRecipe } from "./activity-history";
import {
	mediaCreditItems,
	MediaCreditRails,
	mediaCreditRailsAreEmpty,
	mediaCreditRailsManagedAssets,
	type MediaCreditRailsOverview,
	type MediaCreditSection,
} from "./credit-rails";
import { createMediaCreditsQuery } from "./credits";
import type { MediaCursorPage } from "./cursor-page-state";
import type { MediaEntityRecipe } from "./detail-queries";
import { createMediaEntityQuery } from "./detail-queries";
import { defineMediaDetailSchema, type MediaSummaryResult } from "./detail-schema";
import type { MediaOverviewRelationsRender } from "./overview";
import { mediaReviewActivityView } from "./review-activity-state";
import { defineMediaReviewActivityTab } from "./review-activity-tab";
import type {
	MediaEntitySummaryValue,
	MediaSummaryArtwork,
	MediaSummaryFact,
	MediaSummaryHeaderDetail,
	MediaSummaryLink,
} from "./summary-state";

const ALIAS_CHIP_LIMIT = 4;

export type MediaCreatorSchemaDescriptor<
	Summary extends CreatorSummary,
	Slug extends MediaCreatorCreditSlug,
	Overview extends MediaCreditRailsOverview<Slug>,
> = {
	readonly kind: MediaReviewKind;
	readonly artwork: MediaSummaryArtwork;
	readonly creditSections: readonly MediaCreditSection<Slug>[];
	readonly facts: (summary: Summary, copy: MediaCopy) => readonly MediaSummaryFact[];
	readonly links: (copy: MediaCopy, summary: Summary) => readonly MediaSummaryLink[];
	readonly recipes: {
		readonly overviewRecipe: MediaEntityRecipe<Overview>;
		readonly historyRecipe: MediaHistoryRecipe<MediaReviewActivityEvent>;
		readonly activityRecipe: MediaEntityRecipe<MediaReviewActivityResult>;
		readonly summaryRecipe: MediaEntityRecipe<MediaSummaryResult<Summary>>;
		readonly creditsRecipe: (input: {
			readonly reference: PluginIdentityReference;
		}) => Recipe<MediaCursorPage<MediaCreatorCredit>, typeof creatorCreditParameters.schema>;
	};
};

type CreatorSummary = MediaEntitySummaryValue & {
	readonly alternateNames: null | readonly string[];
	readonly collections: { readonly items: readonly { readonly id: string }[] };
};

export const defineCreatorMediaSchema = <
	Summary extends CreatorSummary,
	Slug extends MediaCreatorCreditSlug,
	Overview extends MediaCreditRailsOverview<Slug>,
>(
	descriptor: MediaCreatorSchemaDescriptor<Summary, Slug, Overview>,
) => {
	const { kind, recipes } = descriptor;

	const creditsQuery = createMediaCreditsQuery(
		recipes.creditsRecipe,
		(input: {
			readonly target: Slug;
			readonly entityId: string;
			readonly after: null | string;
		}) => ({ target: input.target, entityId: input.entityId }),
		"credits",
	);
	const overviewQuery = createMediaEntityQuery(
		(input) => recipes.overviewRecipe({ reference: input.reference }),
		(data) => mediaCreditItems<Slug>(data).map(({ id }) => id),
	);

	const { Activity, ActivityTab, mapActivity, activityQuery } = defineMediaReviewActivityTab({
		kind,
		historyRecipe: recipes.historyRecipe,
		activityRecipe: recipes.activityRecipe,
	});

	const header = (summary: Summary, copy: MediaCopy): MediaSummaryHeaderDetail => ({
		identityDetail: undefined,
		rail: { logActivity: undefined },
		facts: descriptor.facts(summary, copy),
		links: descriptor.links(copy, summary),
		chips: (summary.alternateNames ?? []).slice(0, ALIAS_CHIP_LIMIT),
	});

	const overviewIsEmpty = (overview: Overview) => mediaCreditRailsAreEmpty<Slug>(overview);

	const overviewManagedAssets = (overview: Overview) =>
		mediaCreditRailsManagedAssets<Slug>(overview);

	const overviewRelations: MediaOverviewRelationsRender<Overview> = ({
		compact,
		overview,
		entityId,
		safeAreaTop,
	}) => (
		<MediaCreditRails
			compact={compact}
			entityId={entityId}
			overview={overview}
			safeAreaTop={safeAreaTop}
			creditsQuery={creditsQuery}
			sections={descriptor.creditSections}
		/>
	);

	const screen = defineMediaDetailSchema<Summary, Overview>({
		header,
		ActivityTab,
		overviewIsEmpty,
		overviewRelations,
		panels: () => ({}),
		defaultTab: "overview",
		artwork: descriptor.artwork,
		summaryRecipe: recipes.summaryRecipe,
		overviewNoticeTitle: catalogMessage("credits.notice"),
		overviewLoadingDetail: catalogMessage("group.overview-loading"),
		overview: { query: overviewQuery, assets: overviewManagedAssets },
		tabs: (text) => [
			{ value: "overview", label: text("tabs.overview") },
			{ value: "activity", label: text("browse.field.activity") },
		],
	});

	return {
		...screen,
		Activity,
		mapActivity,
		ActivityTab,
		overviewQuery,
		activityQuery,
		overviewIsEmpty,
		overviewRelations,
		overviewManagedAssets,
		activityView: mediaReviewActivityView,
	};
};
