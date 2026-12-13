import type {
	ApplicationArrangement,
	ApplicationDestination,
	HomeLayout,
} from "@ryot-io/contract/modules/applications/schemas";

import {
	type ArrangedDestination,
	arrangedDestinations,
	isCalendarDestination,
} from "#/modules/shell/destinations";

export type HomeMode = HomeLayout["mode"];

export type HomeSection = HomeLayout["sections"][number];
export type HomeList = "pages" | "actions" | "summaries";
export type PinnedAction = ApplicationDestination & {
	readonly tracker: NonNullable<ApplicationDestination["tracker"]>;
};

type Arrangement = typeof ApplicationArrangement.Type;

export const SUMMARY_LIMIT = 4;

export const HOME_SECTIONS: readonly HomeSection[] = ["actions", "shortcuts", "summaries", "pages"];

export const HOME_MODES: readonly HomeMode[] = ["journal", "focused", "empty"];

export const presetSections = (mode: HomeMode): readonly HomeSection[] => {
	if (mode === "journal") {
		return HOME_SECTIONS;
	}
	return mode === "focused" ? ["actions", "shortcuts"] : [];
};

export const DEFAULT_HOME_LAYOUT: HomeLayout = {
	pages: null,
	actions: null,
	mode: "journal",
	summaries: null,
	sections: HOME_SECTIONS,
};

export const homeLayout = (arrangement: Arrangement): HomeLayout =>
	arrangement.layout ?? DEFAULT_HOME_LAYOUT;

const destinationOf = (arrangement: Arrangement, key: string) =>
	arrangement.catalog.find((destination) => destination.key === key);

const listedPage = (arrangement: Arrangement, key: string) => {
	const destination = destinationOf(arrangement, key);
	return destination === undefined || isCalendarDestination(destination) ? null : destination;
};

const listedSummary = (arrangement: Arrangement, key: string) => {
	const destination = listedPage(arrangement, key);
	return destination?.summary === true ? destination : null;
};

const listedAction = (arrangement: Arrangement, key: string): null | PinnedAction => {
	const destination = destinationOf(arrangement, key);
	return destination?.tracker === undefined ||
		!arrangement.active.includes(key) ||
		!(arrangement.pinnedActions ?? []).includes(key)
		? null
		: { ...destination, tracker: destination.tracker };
};

const resolved = <T>(keys: readonly string[], resolve: (key: string) => T | null) =>
	keys.flatMap((key) => {
		const item = resolve(key);
		return item === null ? [] : [item];
	});

export const homePages = (
	arrangement: Arrangement,
	layout: HomeLayout,
): readonly ArrangedDestination[] =>
	layout.pages === null
		? arrangedDestinations(arrangement).filter(
				({ destination }) => destination === null || !isCalendarDestination(destination),
			)
		: resolved(layout.pages, (key) => {
				const destination = listedPage(arrangement, key);
				return destination === null ? null : { key, destination };
			});

export const homeSummaries = (
	arrangement: Arrangement,
	layout: HomeLayout,
): readonly ApplicationDestination[] =>
	(layout.summaries === null
		? homePages(arrangement, layout).flatMap(({ destination }) =>
				destination?.summary === true ? [destination] : [],
			)
		: resolved(layout.summaries, (key) => listedSummary(arrangement, key))
	).slice(0, SUMMARY_LIMIT);

export const homeActions = (
	arrangement: Arrangement,
	layout: HomeLayout,
): readonly PinnedAction[] =>
	resolved(layout.actions ?? arrangement.pinnedActions ?? [], (key) =>
		listedAction(arrangement, key),
	);

export const listCandidates = (
	arrangement: Arrangement,
	list: HomeList,
): readonly ApplicationDestination[] =>
	arrangement.catalog.filter(
		(destination) =>
			!isCalendarDestination(destination) && (list !== "summaries" || destination.summary),
	);

const listKeys = (arrangement: Arrangement, layout: HomeLayout, list: HomeList) => {
	if (list === "pages") {
		return layout.pages ?? arrangement.active;
	}
	if (list === "summaries") {
		return layout.summaries ?? homeSummaries(arrangement, layout).map(({ key }) => key);
	}
	return layout.actions ?? arrangement.pinnedActions ?? [];
};

const listed = (arrangement: Arrangement, list: HomeList, key: string) => {
	if (list === "pages") {
		return listedPage(arrangement, key);
	}
	return list === "summaries" ? listedSummary(arrangement, key) : listedAction(arrangement, key);
};

export const listedDestinations = (
	arrangement: Arrangement,
	layout: HomeLayout,
	list: HomeList,
): readonly ApplicationDestination[] =>
	resolved(listKeys(arrangement, layout, list), (key) => listed(arrangement, list, key));

export const withListed = (
	arrangement: Arrangement,
	layout: HomeLayout,
	list: HomeList,
	next: readonly string[],
): HomeLayout => {
	let index = 0;
	const kept = listKeys(arrangement, layout, list).flatMap((key) => {
		if (listed(arrangement, list, key) === null) {
			return [key];
		}
		index += 1;
		return index > next.length ? [] : [next[index - 1]];
	});
	return { ...layout, [list]: [...kept, ...next.slice(index)] };
};
