import type { ApplicationPagePreference } from "@ryot-io/contract/modules/applications/schemas";
import { EntityBrowserLayout } from "@ryot-io/contract/modules/saved-views/schemas";
import type { PluginPageSearchUpdate } from "@ryot-io/plugin-client-contract";
import { Schema } from "effect";

type PagePreferenceChange = {
	readonly sort?: null | string;
	readonly layout?: EntityBrowserLayout;
};

type PageControlsSearch = {
	readonly sort?: string | undefined;
	readonly layout?: string | undefined;
};

const isLayout = Schema.is(EntityBrowserLayout);

export const preferredPageSearch = (
	preference: null | ApplicationPagePreference,
	layouts: readonly EntityBrowserLayout[],
	search: PageControlsSearch,
): null | PluginPageSearchUpdate => {
	const sort = search.sort === undefined ? preference?.sort : null;
	const layout =
		search.layout === undefined && preference?.layout && layouts.includes(preference.layout)
			? preference.layout
			: null;
	if (!sort && !layout) {
		return null;
	}
	return { ...(sort ? { sort } : {}), ...(layout ? { layout } : {}) };
};

export const pagePreferenceChange = (
	update: PluginPageSearchUpdate,
	layouts: readonly EntityBrowserLayout[],
	search: PageControlsSearch,
): null | PagePreferenceChange => {
	const { sort, layout } = update;
	const sortChanged = "sort" in update && sort !== (search.sort ?? null);
	const layoutChanged = isLayout(layout) && layout !== search.layout && layouts.includes(layout);
	if (!sortChanged && !layoutChanged) {
		return null;
	}
	return { ...(sortChanged ? { sort } : {}), ...(layoutChanged ? { layout } : {}) };
};
