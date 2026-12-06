import {
	collectManagedAssetLocators,
	createRyotQuery,
	useDisplayText,
} from "@ryot-app/plugin-client-sdk/react";
import type { Recipe } from "@ryot-app/plugin-kit/ryotql";
import { compareCodeUnits } from "@ryot-app/plugin-kit/schema";
import { formatDuration } from "@ryot-app/plugin-ui-sdk";

import type { MediaPresentationDataOf, MediaSummaryOf } from "../../shared/media-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { videoGameRelationKinds } from "../../shared/video-game";
import { videoGameDerivativesRecipe, videoGameRecipes } from "../../shared/video-game-recipes";
import { mediaFlatActivityCopy } from "../media/activity-copy";
import { mediaActivityTimeLabel } from "../media/activity-timeline";
import { mediaCursorPageError } from "../media/cursor-page-state";
import { MediaCursorPages } from "../media/cursor-pages";
import { MediaDetailModalButton } from "../media/detail-modal";
import { MediaEntityTile } from "../media/entity-rail";
import { defineFlatMediaSchema, type MediaOverviewRail } from "../media/flat-schema";
import type { MediaSummaryFact } from "../media/summary-state";
import { type MediaCopy, useMediaCopy } from "../messages";
import { mediaSchemaAspects } from "../schema-aspects";
import { videoGameOverviewTrailing } from "./sections";

type VideoGameSummary = MediaSummaryOf<typeof videoGameRecipes>;

type VideoGamePresentation = MediaPresentationDataOf<typeof videoGameRecipes>;

type VideoGameOverview = Recipe.Success<ReturnType<typeof videoGameRecipes.overviewRecipe>>;

/** Groups children without a provider kind; it is a key, never displayed. */
const RELATED_KIND = "Related";

const RELATION_KIND_CODES = [
	["DLC", "DLC"],
	["Mod", "Mod"],
	["Port", "Port"],
	["Remake", "Remake"],
	["Edition", "Edition"],
	["Remaster", "Remaster"],
	["Expansion", "Expansion"],
	["Expanded Game", "Expanded_Game"],
	["Standalone Expansion", "Standalone_Expansion"],
] as const;

const relationCode = (kind: string) => RELATION_KIND_CODES.find(([known]) => known === kind)?.[1];

const relationPlural = (kind: string) => {
	const code = relationCode(kind);
	return code === undefined ? kind : catalogMessage("video-game.relation-plural", { kind: code });
};

const originalOf = (parent: { readonly name: string; readonly kind: null | string }) => {
	if (parent.kind === null) {
		return catalogMessage("video-game.original-of", { kind: "related", name: parent.name });
	}
	const code = relationCode(parent.kind);
	return code === undefined
		? catalogMessage("video-game.original-of-custom", { kind: parent.kind, name: parent.name })
		: catalogMessage("video-game.original-of", { kind: code, name: parent.name });
};

const kindRank = (kind: string) => {
	const rank = videoGameRelationKinds.findIndex((known) => known === kind);
	return rank === -1 ? videoGameRelationKinds.length : rank;
};

export const videoGameSummaryFacts = (
	game: VideoGameSummary,
	{ text, formatters }: MediaCopy,
): readonly MediaSummaryFact[] => {
	const mainAndExtras = game.timeToBeat?.mainAndExtras ?? undefined;
	return [
		...(game.gameType === null
			? []
			: [{ icon: "gamepad-2", value: game.gameType, label: text("property.type") }]),
		...(mainAndExtras === undefined
			? []
			: [
					{
						icon: "hourglass",
						label: text("fact.time-to-beat"),
						value: formatDuration(formatters, mainAndExtras * 60, "minute"),
					},
				]),
	];
};

type Derivative = VideoGameOverview["derivatives"]["items"][number];

const kindTitle = (kind: string) =>
	kind === RELATED_KIND ? catalogMessage("video-game.related") : relationPlural(kind);

/** Derived games by relation kind, in display order. */
const derivativesByKind = (items: readonly Derivative[]) => {
	const children = new Map<string, Derivative[]>();
	for (const item of items) {
		const kind = item.kind ?? RELATED_KIND;
		children.set(kind, [...(children.get(kind) ?? []), item]);
	}
	return [...children].sort(
		([left], [right]) => kindRank(left) - kindRank(right) || compareCodeUnits(left, right),
	);
};

const derivativesQuery = createRyotQuery<
	{ readonly entityId: string; readonly after: null | string },
	VideoGameOverview["derivatives"]
>(
	({ input, client }) =>
		client.data.query(
			videoGameDerivativesRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }),
			{ entityId: input.entityId },
			{ pages: { derivatives: { after: input.after ?? undefined } } },
		),
	{
		entityWatch: ({ data, input }) => ({
			foreground: [input.entityId],
			visible: data?.items.map(({ id }) => id) ?? [],
		}),
	},
);

function AllDerivatives(props: {
	readonly compact: boolean;
	readonly entityId: string;
	readonly safeAreaTop: number;
}) {
	const { text, local } = useMediaCopy();
	const displayText = useDisplayText();
	const titleText = (title: ReturnType<typeof kindTitle>) =>
		typeof title === "string" ? displayText(title) : local(title);
	return (
		<MediaDetailModalButton
			compact={props.compact}
			safeAreaTop={props.safeAreaTop}
			closeLabel={text("video-game.derivatives-close")}
			triggerLabel={text("credits.view-all", { kind: "all" })}
			title={local(catalogMessage("video-game.derivatives-title"))}
		>
			<MediaCursorPages
				query={derivativesQuery}
				input={{ entityId: props.entityId }}
				getPageInput={(input, after) => ({ ...input, after })}
				assets={(items) =>
					collectManagedAssetLocators(items.map(({ image }) => image ?? undefined))
				}
				copy={{
					empty: text("group.members-empty", { unit: "game" }),
					error: (state) => mediaCursorPageError(text, { state, kind: "game" }),
					loading: {
						title: text("group.members-loading", { unit: "game" }),
						detail: text("group.members-loading-detail", { unit: "game" }),
					},
				}}
				renderItems={(items) => (
					<div className="flex flex-col gap-6">
						{derivativesByKind(items).map(([kind, games]) => (
							<section key={kind} className="flex flex-col gap-3">
								<h3 className="font-ui font-medium text-sm text-text">
									{titleText(kindTitle(kind))}
								</h3>
								<div className="flex flex-wrap gap-3">
									{games.map((game) => (
										<MediaEntityTile
											item={game}
											key={game.id}
											compact={props.compact}
											isInMediaLibrary={game.isInMediaLibrary}
											aspect={mediaSchemaAspects["video-game"]}
										/>
									))}
								</div>
							</section>
						))}
					</div>
				)}
			/>
		</MediaDetailModalButton>
	);
}

export const videoGameOverviewRails = (
	overview: VideoGameOverview,
): readonly MediaOverviewRail[] => {
	const children = derivativesByKind(overview.derivatives.items);
	const all = overview.derivatives.pageInfo.hasMore
		? (context: Parameters<NonNullable<MediaOverviewRail["action"]>>[0]) => (
				<AllDerivatives {...context} />
			)
		: undefined;
	return [
		...overview.originals.items.map((parent) => ({
			items: [parent],
			title: originalOf(parent),
			key: `original:${parent.id}`,
		})),
		...children.map(([kind, items], index) => ({
			items,
			key: `kind:${kind}`,
			title: kindTitle(kind),
			action: index === 0 ? all : undefined,
		})),
	];
};

export const videoGamePresentationFacts = (
	game: VideoGamePresentation,
	{ formatters }: MediaCopy,
) =>
	game.timeToBeatMainAndExtras === null
		? []
		: [formatDuration(formatters, game.timeToBeatMainAndExtras * 60, "minute")];

export const videoGameSchema = defineFlatMediaSchema({
	recipes: videoGameRecipes,
	facts: videoGameSummaryFacts,
	overviewRails: videoGameOverviewRails,
	aspect: mediaSchemaAspects["video-game"],
	overviewTrailing: videoGameOverviewTrailing,
	presentationFacts: videoGamePresentationFacts,
	group: { actionLabel: catalogMessage("group.view-collection") },
	overviewLoadingDetail: catalogMessage("overview.loading.video-game"),
	activityCopy: (copy) => mediaFlatActivityCopy(copy, { verb: "play", kind: "video_game" }),
	measureFigure: { value: mediaActivityTimeLabel, label: catalogMessage("activity.figure-time") },
	logActivity: {
		family: "flat",
		copy: { verb: "play", kind: "video_game" },
		prominentDetails: ["platform", "consumedOn", "timeSpent", "completionExtent"],
	},
	creditCopy: {
		people: catalogMessage("credits.cast-credits"),
		notice: catalogMessage("credits.notice.video-game"),
		companies: catalogMessage("credits.developers-publishers"),
	},
});
