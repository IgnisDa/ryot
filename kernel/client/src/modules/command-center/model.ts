import type { JournalMoment } from "@ryot-io/contract/modules/applications/history";
import type {
	ApplicationArrangement,
	ApplicationDestination,
} from "@ryot-io/contract/modules/applications/schemas";
import type { AssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import type { SavedViewDisplayValue } from "@ryot-io/contract/modules/saved-views/schemas";
import { formatDisplayText } from "@ryot-io/i18n/format";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { LibrarySearchHit } from "@ryot-io/ryotql-recipes/saved-views";
import { Result } from "effect";

import { ASSISTANT_NAME } from "#/modules/assistant/presentation";
import type { PinnedAction } from "#/modules/home/daily-actions";
import {
	type FoundView,
	type LibraryCommit,
	rankedHits,
	type RecordMatch,
} from "#/modules/library-search/search";
import {
	destinationScope,
	KERNEL_OWNER,
	type LibraryView,
	schemaScope,
} from "#/modules/library-search/views";
import { settingsGroups } from "#/modules/settings/sections";

const TOP_RESULT_LIMIT = 5;
const PAGE_PREVIEW_LIMIT = 3;
const IDLE_GROUP_LIMIT = 4;
const RECORD_PREVIEW_LIMIT = 3;

type Translate = (message: Message) => Text;
type Arrangement = typeof ApplicationArrangement.Type;

export const ALL_FILTER = "all";
export const PAGES_FILTER = "pages";
export const RECORDS_FILTER = "records";

export type CommandFilter = {
	readonly key: string;
	readonly label: Text;
	readonly count?: number | undefined;
};

export type CommandGroup = {
	readonly key: string;
	readonly heading: string;
	readonly count?: number | undefined;
	readonly options: readonly CommandOption[];
};

export type CommandResults = {
	readonly empty: boolean;
	readonly filter: string;
	readonly failed: readonly string[];
	readonly groups: readonly CommandGroup[];
	readonly filters: readonly CommandFilter[];
};

export type CommandOption = {
	readonly id: string;
	readonly href: string;
	readonly icon: string;
	readonly label: string;
	readonly group: string;
	readonly scope: SearchScope;
	readonly tag?: string | undefined;
	/** Runs instead of opening `href`. */
	readonly action?: undefined | "sign-out";
	readonly description?: string | undefined;
	readonly art?: undefined | { readonly image: null | AssetLocator };
};

type SearchScope = null | readonly string[];

const matchesText = (text: string, query: string) =>
	text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());

export const activeDestinations = (arrangement: Arrangement): readonly ApplicationDestination[] => {
	const byKey = new Map(arrangement.catalog.map((destination) => [destination.key, destination]));
	return arrangement.active.flatMap((key) => byKey.get(key) ?? []);
};

export const everyDestination = (arrangement: Arrangement): readonly ApplicationDestination[] => {
	const active = new Set(arrangement.active);
	return [
		...activeDestinations(arrangement),
		...arrangement.catalog.filter(({ key }) => !active.has(key)),
	];
};

export const scopeCoverage = (
	destinations: readonly ApplicationDestination[],
): ReadonlySet<string> =>
	new Set(
		destinations.flatMap((destination) => [
			destinationScope(destination.key),
			...destination.search.map((slug) => schemaScope(destination.packageId ?? KERNEL_OWNER, slug)),
		]),
	);

export const withinScope = (scope: SearchScope, coverage: ReadonlySet<string>) =>
	scope === null || scope.every((part) => coverage.has(part));

export const destinationOptions = (input: {
	readonly t: Translate;
	readonly destinations: readonly ApplicationDestination[];
}): readonly CommandOption[] => {
	const { t } = input;
	const group = t(kernelMessage("client.command-center.go-to"));
	const settings = t(kernelMessage("client.settings.title"));
	return [
		...input.destinations.map((destination) => ({
			group,
			icon: destination.icon,
			href: destination.href,
			id: `destination:${destination.key}`,
			scope: [destinationScope(destination.key)],
			label: formatDisplayText(t, destination.name),
		})),
		{
			group,
			scope: null,
			href: "/assistant",
			icon: "message-circle",
			id: "kernel:assistant",
			label: t(kernelMessage("client.route.assistant.conversations", { name: ASSISTANT_NAME })),
		},
		{
			group,
			scope: null,
			label: settings,
			icon: "settings",
			href: "/settings",
			id: "kernel:settings",
		},
		...settingsGroups.flatMap((settingsGroup) =>
			settingsGroup.sections.map((section) => ({
				group,
				scope: null,
				icon: section.icon,
				href: section.path,
				description: settings,
				id: `settings:${section.slug}`,
				label: formatDisplayText(t, section.label),
			})),
		),
		{
			group,
			scope: null,
			href: "/navigation",
			id: "kernel:navigation",
			icon: "sliders-horizontal",
			label: t(kernelMessage("client.shell.customize.title")),
		},
		{
			group,
			scope: null,
			icon: "logout",
			action: "sign-out",
			id: "kernel:sign-out",
			href: "/settings/account",
			label: t(kernelMessage("common.action.sign-out")),
		},
	];
};

export const loggedOptions = (
	t: Translate,
	moments: readonly JournalMoment[],
): readonly CommandOption[] =>
	moments.flatMap(({ key, icon, href, image, label, title }) =>
		href === null
			? []
			: [
					{
						icon,
						href,
						scope: null,
						art: { image },
						id: `logged:${key}`,
						label: formatDisplayText(t, title),
						description: formatDisplayText(t, label),
						group: t(kernelMessage("client.command-center.logged")),
					},
				],
	);

export const logOptions = (
	t: Translate,
	actions: readonly PinnedAction[],
): readonly CommandOption[] =>
	actions.map(({ key, icon, name, tracker }) => ({
		icon,
		id: `log:${key}`,
		href: tracker.actionHref,
		scope: [destinationScope(key)],
		group: t(kernelMessage("client.home.journal.log")),
		label: t(kernelMessage("client.home.pinned.log", { name: formatDisplayText(t, name) })),
	}));

const filterOptions = (options: readonly CommandOption[], query: string) =>
	query.trim() === "" ? options : options.filter(({ label }) => matchesText(label, query));

const recordOption = (group: string, match: RecordMatch): CommandOption => {
	const target = new URLSearchParams(
		match.entryId === null ? { item: match.itemId } : { entry: match.entryId },
	);
	return {
		group,
		scope: null,
		label: match.itemName,
		icon: "clipboard-list",
		tag: match.trackerName,
		description: match.excerpt === "" ? undefined : match.excerpt,
		id: `record:${match.trackerId}:${match.entryId ?? match.itemId}`,
		href: `/trackers/${encodeURIComponent(match.trackerId)}?${target.toString()}`,
	};
};

type DisplayValueText = (value: SavedViewDisplayValue) => string;

const hitOption = (
	displayValue: DisplayValueText,
	view: LibraryView,
	hit: LibrarySearchHit,
): CommandOption => {
	const subtitle = hit.subtitle === null ? "" : displayValue(hit.subtitle);
	return {
		tag: view.name,
		icon: view.icon,
		label: hit.name,
		group: view.name,
		scope: view.scope,
		id: `entity:${view.id}:${hit.entityId}`,
		href: `/e/${encodeURIComponent(hit.entityId)}`,
		description: subtitle === "" ? undefined : subtitle,
		art: view.settings.summary.image === null ? undefined : { image: hit.image },
	};
};

export const idleGroups = (input: {
	readonly t: Translate;
	readonly log: readonly CommandOption[];
	readonly logged: readonly CommandOption[];
	readonly recents: readonly CommandOption[];
	readonly destinations: readonly CommandOption[];
}): readonly CommandGroup[] => {
	const group = (key: string, heading: Message, options: readonly CommandOption[]) => ({
		key,
		heading: input.t(heading),
		options: options.slice(0, IDLE_GROUP_LIMIT),
	});
	const recents = group("recents", kernelMessage("client.command-center.recent"), input.recents);
	const opened = new Set(recents.options.map(({ href }) => href));
	const groups = [
		recents,
		group(
			"logged",
			kernelMessage("client.command-center.logged"),
			input.logged.filter(({ href }) => !opened.has(href)),
		),
		group("log", kernelMessage("client.home.journal.log"), input.log),
	].filter(({ options }) => options.length > 0);
	return recents.options.length > 0 || input.logged.length > 0
		? groups
		: [
				...groups,
				{
					key: "go-to",
					options: input.destinations,
					heading: input.t(kernelMessage("client.command-center.go-to")),
				},
			];
};

export const commandResults = (input: {
	readonly t: Translate;
	readonly filter: string;
	readonly commit: LibraryCommit;
	readonly displayValue: DisplayValueText;
	readonly destinations: readonly CommandOption[];
}): CommandResults => {
	const { query, outcomes } = input.commit;
	const found = outcomes.flatMap(({ view, outcome }): readonly FoundView[] =>
		Result.isSuccess(outcome) && outcome.success.total > 0
			? [{ view, result: outcome.success }]
			: [],
	);
	const records = input.commit.records;
	const matches = records !== undefined && Result.isSuccess(records) ? records.success : [];
	const failed = [
		...outcomes.flatMap(({ view, outcome }) => (Result.isFailure(outcome) ? [view.name] : [])),
		...(records !== undefined && Result.isFailure(records)
			? [input.t(kernelMessage("client.command-center.trackers-source"))]
			: []),
	];
	const pages = filterOptions(input.destinations, query);
	const pagesHeading = input.t(kernelMessage("client.command-center.pages"));
	const recordsHeading = input.t(kernelMessage("client.command-center.trackers"));
	const recordOptions = matches.map((match) => recordOption(recordsHeading, match));
	const filters: readonly CommandFilter[] = [
		{ key: ALL_FILTER, label: input.t(kernelMessage("client.command-center.all")) },
		...found.map(({ view, result }) => ({
			key: view.id,
			count: result.total,
			label: formatDisplayText(input.t, view.name),
		})),
		...(matches.length > 0
			? [{ key: RECORDS_FILTER, count: matches.length, label: recordsHeading }]
			: []),
		...(pages.length > 0 ? [{ key: PAGES_FILTER, count: pages.length, label: pagesHeading }] : []),
	];
	const filter = filters.some(({ key }) => key === input.filter) ? input.filter : ALL_FILTER;
	if (filter === PAGES_FILTER) {
		return {
			filter,
			failed,
			filters,
			empty: false,
			groups: [{ key: "pages", options: pages, heading: pagesHeading }],
		};
	}
	if (filter === RECORDS_FILTER) {
		return {
			filter,
			failed,
			filters,
			empty: false,
			groups: [
				{ key: "records", count: matches.length, options: recordOptions, heading: recordsHeading },
			],
		};
	}
	const scoped = found.find(({ view }) => view.id === filter);
	if (scoped !== undefined) {
		return {
			filter,
			failed,
			filters,
			empty: false,
			groups: [
				{
					key: scoped.view.id,
					heading: scoped.view.name,
					count: scoped.result.total,
					options: scoped.result.hits.map((hit) => hitOption(input.displayValue, scoped.view, hit)),
				},
			],
		};
	}
	const top = rankedHits(found, query).slice(0, TOP_RESULT_LIMIT);
	const groups: readonly CommandGroup[] = [
		{
			key: "top",
			count: found.reduce((total, { result }) => total + result.total, 0),
			heading: input.t(kernelMessage("client.command-center.top-results")),
			options: top.map(({ hit, view }) => hitOption(input.displayValue, view, hit)),
		},
		{
			key: "records",
			count: matches.length,
			heading: recordsHeading,
			options: recordOptions.slice(0, RECORD_PREVIEW_LIMIT),
		},
		{ key: "pages", heading: pagesHeading, options: pages.slice(0, PAGE_PREVIEW_LIMIT) },
	];
	return {
		filter,
		failed,
		filters,
		groups: groups.filter(({ options }) => options.length > 0),
		empty: top.length === 0 && pages.length === 0 && matches.length === 0,
	};
};

export const selectableOptions = (groups: readonly CommandGroup[]) =>
	groups.flatMap(({ options }) => options);
