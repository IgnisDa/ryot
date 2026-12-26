import {
	type Formatters,
	type RyotQueryResult,
	useFormatters,
	usePluginIdentity,
	usePluginUserSettings,
	useRyotQuery,
	useUserPreferences,
} from "@ryot-io/plugin-client-sdk/react";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { Recipe } from "@ryot-io/plugin-kit/ryotql";
import { compareCodeUnits, localDateOf, type TimeZone, UTC } from "@ryot-io/plugin-kit/schema";

import { PLUGIN_PACKAGE_ID } from "../../shared/plugin-identity";
import { mediaAspectOf } from "../../shared/schema-aspects";
import { upcomingRecipe } from "../../shared/upcoming-recipes";
import { upcomingSettings } from "../../shared/upcoming-settings";
import { type MediaText, useMediaMessages } from "../messages";
import { HomeRail, type HomeRailPlacement, type HomeTile } from "./home-rail";
import { airingDayCaption, episodePositionLabel, moreLabel } from "./labels";
import { createHomeSectionQuery } from "./section-query";

const RAIL_LIMIT = 20;

type UpcomingSelection = ReturnType<typeof upcomingSettings>;
type UpcomingData = { readonly titles: Recipe.Success<ReturnType<typeof upcomingRecipe>> };
const upcomingQuery = createHomeSectionQuery(
	(input: UpcomingSelection, client) =>
		client.data
			.query(upcomingRecipe({ reference: client.pluginIdentity(PLUGIN_PACKAGE_ID) }), {
				daysAhead: input.daysAhead,
				onePerTitle: input.onePerTitle,
			})
			.pipe(Effect.map((titles) => ({ titles }))),
	(data) => data.titles.map(({ entity }) => entity.id),
);

/**
 * Occurrences by local day; a date-only entry leads the instants of its day. With one entry per
 * title, a title keeps its soonest occurrence and counts the rest of its window across sources.
 */
const upcomingTiles = (
	text: MediaText,
	formatters: Formatters,
	data: UpcomingData,
	today: string,
	onePerTitle: boolean,
	timeZone: TimeZone,
): readonly HomeTile[] => {
	const totals = new Map<string, number>();
	for (const { total, entity } of data.titles) {
		totals.set(entity.id, (totals.get(entity.id) ?? 0) + total);
	}
	const seen = new Set<string>();
	return data.titles
		.flatMap(({ entity, occurrences }) =>
			occurrences.map((occurrence) => {
				const day = localDateOf(occurrence.airsAt, timeZone);
				return {
					day,
					entity,
					occurrence,
					order: occurrence.dateOnly ? day : `${day}${occurrence.airsAt}`,
				};
			}),
		)
		.sort((left, right) => compareCodeUnits(left.order, right.order))
		.filter(({ entity }) => {
			if (!onePerTitle) {
				return true;
			}
			const first = !seen.has(entity.id);
			seen.add(entity.id);
			return first;
		})
		.slice(0, RAIL_LIMIT)
		.map(({ day, entity, occurrence }) => {
			const show = entity.schemaSlug === "show";
			const more = onePerTitle ? (totals.get(entity.id) ?? 1) - 1 : 0;
			return {
				item: entity,
				key: occurrence.key,
				aspect: show ? "wide" : mediaAspectOf(entity.schemaSlug),
				art: show ? (occurrence.image ?? entity.backdrop ?? entity.image ?? undefined) : undefined,
				lines: [
					occurrence.episode === null ? undefined : episodePositionLabel(text, occurrence.episode),
					moreLabel(text, airingDayCaption(text, formatters, day, today), more),
				],
			};
		});
};

export function UpcomingRail(props: {
	readonly today: string;
	readonly compact: boolean;
	readonly onePerTitle: boolean;
	readonly result: RyotQueryResult<UpcomingData>;
	readonly placement?: undefined | HomeRailPlacement;
}) {
	const text = useMediaMessages();
	const formatters = useFormatters();
	const timeZone = useUserPreferences().data?.timeZone ?? UTC;
	return (
		<HomeRail
			result={props.result}
			compact={props.compact}
			placement={props.placement}
			title={text("home.upcoming.title")}
			tiles={(data) =>
				upcomingTiles(text, formatters, data, props.today, props.onePerTitle, timeZone)
			}
		/>
	);
}

export function UpcomingSection(props: {
	readonly today: string;
	readonly compact: boolean;
	readonly placement?: HomeRailPlacement;
}) {
	const text = useMediaMessages();
	const settings = usePluginUserSettings(usePluginIdentity(PLUGIN_PACKAGE_ID).pluginId);
	if (settings.data === undefined) {
		return (
			<HomeRail
				tiles={() => []}
				result={settings}
				compact={props.compact}
				placement={props.placement}
				title={text("home.upcoming.title")}
			/>
		);
	}
	return (
		<UpcomingQueryRail
			today={props.today}
			compact={props.compact}
			placement={props.placement}
			selection={upcomingSettings(settings.data)}
		/>
	);
}

function UpcomingQueryRail(props: {
	readonly today: string;
	readonly compact: boolean;
	readonly selection: UpcomingSelection;
	readonly placement: undefined | HomeRailPlacement;
}) {
	const result = useRyotQuery(upcomingQuery, props.selection);
	return (
		<UpcomingRail
			result={result}
			today={props.today}
			compact={props.compact}
			placement={props.placement}
			onePerTitle={props.selection.onePerTitle}
		/>
	);
}
