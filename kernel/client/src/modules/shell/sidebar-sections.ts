import type { NavigationView } from "@ryot-io/ryotql-recipes/navigation";

import { savedViewHref } from "#/modules/plugins/catalog/location";

export const navigationViewHref = (view: Pick<NavigationView, "packageId" | "reference">) => {
	const href = savedViewHref(view.reference, view.packageId);
	if (href === undefined) {
		throw new Error("Plugin saved view is missing its package identity");
	}
	return href;
};
