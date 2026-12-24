import { useFormatters } from "@ryot-io/plugin-client-sdk/react";
import type { Formatters, RyotQueryResult } from "@ryot-io/plugin-client-sdk/react";
import type { Recipe } from "@ryot-io/plugin-kit/ryotql";
import { compareCodeUnits } from "@ryot-io/plugin-kit/schema";

import {
	type EpisodicByLifecycleStateResult,
	type FlatByLifecycleStateResult,
	libraryByLifecycleStateRecipe,
} from "../../shared/lifecycle-list-recipes";
import { followedMediaSchemaSlugs } from "../../shared/media-schema-slugs";
import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { mediaAspectOf } from "../../shared/schema-aspects";
import { mediaProgressLabel } from "../media/activity-copy";
import { MediaProgressBar } from "../media/primitives";
import { type MediaText, useMediaMessages } from "../messages";
import { HomeRail, type HomeRailPlacement, type HomeTile } from "./home-rail";
import { episodePositionLabel, resumeLabel } from "./labels";
import { createHomeSectionQuery } from "./section-query";

const RAIL_LIMIT = 20;

export const IN_PROGRESS = { state: "in_progress", mediaTypes: followedMediaSchemaSlugs } as const;
export type LibraryStateData = Recipe.Success<ReturnType<typeof libraryByLifecycleStateRecipe>>;
type LibraryEntry =
	| { readonly kind: "flat"; readonly item: FlatByLifecycleStateResult["items"][number] }
	| { readonly kind: "episodic"; readonly item: EpisodicByLifecycleStateResult["items"][number] };

const activityOrder = (entry: LibraryEntry) => entry.item.latestActivityAt ?? "";

export const libraryEntries = (data: LibraryStateData): readonly LibraryEntry[] =>
	[
		...data.flat.items.map((item) => ({ item, kind: "flat" as const })),
		...data.show.items.map((item) => ({ item, kind: "episodic" as const })),
		...data.podcast.items.map((item) => ({ item, kind: "episodic" as const })),
	]
		.sort((left, right) => compareCodeUnits(activityOrder(right), activityOrder(left)))
		.slice(0, RAIL_LIMIT);
export const libraryStateQuery = createHomeSectionQuery(
	(
		input: {
			readonly state: "backlog" | "in_progress";
			readonly mediaTypes?: typeof followedMediaSchemaSlugs;
		},
		client,
	) =>
		client.data.query(
			libraryByLifecycleStateRecipe(client.pluginIdentity(PLUGIN_PACKAGE_ID)),
			{
				states: [input.state],
				...(input.mediaTypes === undefined ? {} : { mediaTypes: input.mediaTypes }),
			},
			{
				pages: {
					flat: { limit: RAIL_LIMIT },
					show: { limit: RAIL_LIMIT },
					podcast: { limit: RAIL_LIMIT },
				},
			},
		),
	(data) => libraryEntries(data).map(({ item }) => item.id),
);

const continueTile = (
	text: MediaText,
	formatters: Formatters,
	entry: LibraryEntry,
	today: string,
): HomeTile => {
	const { item } = entry;
	const base = { item, key: item.id, aspect: mediaAspectOf(item.schemaSlug) };
	if (entry.kind === "flat") {
		const percent = entry.item.progressPercent;
		return {
			...base,
			lines: [mediaProgressLabel(text, entry.item)],
			overlay:
				percent === null ? undefined : (
					<div className="absolute inset-x-1.5 bottom-1.5">
						<MediaProgressBar percent={percent} />
					</div>
				),
		};
	}
	const { nextUp } = entry.item;
	if (nextUp === null) {
		return { ...base, lines: [resumeLabel(text, formatters, entry.item.latestActivityAt, today)] };
	}
	return { ...base, lines: [episodePositionLabel(text, nextUp), nextUp.name] };
};

export function ContinueRail(props: {
	readonly today: string;
	readonly compact: boolean;
	readonly placement?: HomeRailPlacement;
	readonly result: RyotQueryResult<LibraryStateData>;
}) {
	const formatters = useFormatters();
	const text = useMediaMessages();
	const tile = (entry: LibraryEntry) => continueTile(text, formatters, entry, props.today);
	return (
		<HomeRail
			result={props.result}
			compact={props.compact}
			placement={props.placement}
			title={text("home.continue.title")}
			tiles={(data) => libraryEntries(data).slice(1).map(tile)}
			feature={(data) => {
				const [latest] = libraryEntries(data);
				return latest === undefined ? undefined : tile(latest);
			}}
		/>
	);
}
