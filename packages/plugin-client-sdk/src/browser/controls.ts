import type { EntityBrowserLayout } from "@ryot-io/contract/modules/saved-views/schemas";
import { useValueChange } from "@ryot-io/plugin-ui-sdk";
import type { BrowseSortChoice } from "@ryot-io/ryotql-recipes/browse";
import { decodeFilterParam, encodeFilterParam } from "@ryot-io/ryotql-recipes/filters";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { ViewFilter, ViewFilterField } from "../filters";
import { usePluginLocation } from "../navigation/routing";
import { chosenViewLayout, normalizeViewSearch } from "../plugin-screen";
import { useRyot, useRyotSchedule } from "../queries/provider";

type BrowserControls = {
	readonly sort: string;
	readonly search: string;
	readonly layout: EntityBrowserLayout;
	readonly filter: undefined | ViewFilter;
};

const browserIdentity = (
	key: string,
	search: string,
	sort: string,
	filter: undefined | ViewFilter,
) => JSON.stringify([key, search, sort, encodeFilterParam(filter)]);

const controlsKey = (controls: BrowserControls) =>
	JSON.stringify([
		controls.layout,
		controls.search,
		controls.sort,
		encodeFilterParam(controls.filter),
	]);

/** The layout, search, sort and filter a list shows, kept in step with the page's address. */
export const useBrowserControls = (input: {
	readonly canSearch: boolean;
	readonly identityKey: string;
	readonly defaultLayout: EntityBrowserLayout;
	readonly layouts: readonly EntityBrowserLayout[];
	readonly filterFields: readonly ViewFilterField[];
	readonly sortChoices: readonly BrowseSortChoice[];
}) => {
	const { layouts, canSearch, identityKey, sortChoices, filterFields, defaultLayout } = input;
	const ryot = useRyot();
	const schedule = useRyotSchedule();
	const location = usePluginLocation();
	const params = new URLSearchParams(location.search);
	const requestedSort = params.get("sort") ?? "";
	const requestedSearch = params.get("search") ?? "";
	const requestedControls: BrowserControls = {
		search: canSearch ? requestedSearch : "",
		filter: decodeFilterParam(params.get("filters"), filterFields),
		layout: chosenViewLayout(location.search, layouts, defaultLayout),
		sort: sortChoices.some(
			({ key }) => requestedSort === `${key}-asc` || requestedSort === `${key}-desc`,
		)
			? requestedSort
			: "",
	};
	const [controls, setControls] = useState(requestedControls);
	const [draftSearch, setDraftSearch] = useState(requestedControls.search);
	const controlsRef = useRef(controls);
	const publishedControls = useRef<BrowserControls[]>([]);
	const pendingSearch = useRef<
		| undefined
		| {
				readonly identity: string;
				readonly controls: BrowserControls;
				readonly update: Record<string, null | string>;
		  }
	>(undefined);
	const identity = browserIdentity(identityKey, controls.search, controls.sort, controls.filter);

	const requestedKey = controlsKey(requestedControls);
	useValueChange(requestedKey, () => {
		const acknowledged = publishedControls.current.findIndex(
			(published) => controlsKey(published) === requestedKey,
		);
		if (acknowledged !== -1) {
			publishedControls.current.splice(0, acknowledged + 1);
			return;
		}
		publishedControls.current = [];
		pendingSearch.current = undefined;
		controlsRef.current = requestedControls;
		setControls(requestedControls);
		setDraftSearch(requestedControls.search);
	});
	useEffect(() => {
		controlsRef.current = controls;
	}, [controls]);

	const replacePageSearch = (
		update: Record<string, null | string>,
		next: Partial<BrowserControls>,
	) => {
		const previous = publishedControls.current.at(-1) ?? requestedControls;
		const published = { ...previous, ...next };
		if (controlsKey(published) === controlsKey(previous)) {
			return;
		}
		publishedControls.current.push(published);
		ryot.navigation.pageSearch.replace(update);
	};
	/** Puts a change of what the list shows in the address, once the list `loaded` names is there. */
	const publishPending = (loaded: string) => {
		const pending = pendingSearch.current;
		if (pending?.identity !== loaded) {
			return;
		}
		pendingSearch.current = undefined;
		replacePageSearch(pending.update, {
			sort: pending.controls.sort,
			search: pending.controls.search,
			filter: pending.controls.filter,
		});
	};

	const setQueryControls = (
		update: Partial<Pick<BrowserControls, "sort" | "search" | "filter">>,
	) => {
		const next = { ...controlsRef.current, ...update };
		const nextIdentity = browserIdentity(identityKey, next.search, next.sort, next.filter);
		if (
			nextIdentity ===
			browserIdentity(
				identityKey,
				controlsRef.current.search,
				controlsRef.current.sort,
				controlsRef.current.filter,
			)
		) {
			return;
		}
		controlsRef.current = next;
		pendingSearch.current = {
			controls: next,
			identity: nextIdentity,
			update: {
				sort: next.sort || null,
				search: next.search || null,
				filters: encodeFilterParam(next.filter),
			},
		};
		setControls(next);
	};
	const commitSearch = (value: string) => setQueryControls({ search: normalizeViewSearch(value) });
	const commitDraftSearch = useEffectEvent((value: string) => commitSearch(value));
	useEffect(
		() => schedule.after(300, () => commitDraftSearch(draftSearch)),
		[draftSearch, schedule],
	);
	const setLayout = (value: string) => {
		if (value !== "grid" && value !== "list" && value !== "table") {
			return;
		}
		const next: BrowserControls = { ...controlsRef.current, layout: value };
		controlsRef.current = next;
		setControls(next);
		replacePageSearch({ layout: value }, { layout: value });
	};

	return {
		controls,
		identity,
		setLayout,
		draftSearch,
		setDraftSearch,
		publishPending,
		commitSearch: () => commitSearch(draftSearch),
		setSort: (sort: string) => setQueryControls({ sort }),
		setFilter: (filter: undefined | ViewFilter) => setQueryControls({ filter }),
	};
};
