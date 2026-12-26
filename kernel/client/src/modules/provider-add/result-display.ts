import type { Formatters } from "@ryot-io/i18n/formatters";
import type { Message } from "@ryot-io/i18n/message";
import type { Text } from "@ryot-io/i18n/text";
import { joinMetadata } from "@ryot-io/plugin-client-sdk/react";
import { formatDuration } from "@ryot-io/plugin-ui-sdk";

import type { ProviderSearchResultItem } from "#/modules/provider-add/search-controller";

type MetadataValue = NonNullable<ProviderSearchResultItem["metadata"]>[number];

type ProviderSearchResultItemDisplay = {
	readonly title: string;
	readonly metaText: string | undefined;
	readonly imageUrl: string | undefined;
	readonly description: string | undefined;
};

const metadataText =
	(t: (message: Message) => Text, formatters: Formatters) =>
	(value: MetadataValue): string => {
		if (typeof value !== "object") {
			return String(value);
		}
		return "minutes" in value ? formatDuration(formatters, value.minutes * 60, "minute") : t(value);
	};

export const describeProviderSearchResultItem = (
	item: ProviderSearchResultItem,
	t: (message: Message) => Text,
	formatters: Formatters,
): ProviderSearchResultItemDisplay => {
	return {
		title: item.title,
		imageUrl: item.imageUrl,
		description: item.description,
		metaText: item.metadata && joinMetadata(t, item.metadata.map(metadataText(t, formatters))),
	};
};
