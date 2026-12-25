import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { joinMetadata } from "@ryot-io/plugin-client-sdk/react";

import type { ProviderSearchResultItem } from "#/modules/provider-add/search-controller";

type ProviderSearchResultItemDisplay = {
	readonly title: string;
	readonly metaText: string | undefined;
	readonly imageUrl: string | undefined;
	readonly description: string | undefined;
};

export const describeProviderSearchResultItem = (
	item: ProviderSearchResultItem,
	t: (message: Message) => Text,
): ProviderSearchResultItemDisplay => {
	return {
		title: item.title,
		imageUrl: item.imageUrl,
		description: item.description,
		metaText: item.metadata && joinMetadata(t, item.metadata.map(String)),
	};
};
