import type { Formatters } from "@ryot-io/i18n/formatters";

import type { ProviderSearchResultItem } from "#/modules/provider-add/search-controller";

type ProviderSearchResultItemDisplay = {
	readonly title: string;
	readonly metaText: string | undefined;
	readonly imageUrl: string | undefined;
};

export const describeProviderSearchResultItem = (
	item: ProviderSearchResultItem,
	formatters: Formatters,
): ProviderSearchResultItemDisplay => {
	return {
		title: item.title,
		imageUrl: item.imageUrl,
		metaText:
			item.metadata &&
			formatters.list({ type: "unit", style: "short" }).format(item.metadata.map(String)),
	};
};
