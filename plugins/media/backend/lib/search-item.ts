import type { ProviderSearchResultItem } from "@ryot-io/plugin-backend-sdk/provider";

import { catalogMessage } from "../../shared/messages.generated";

type MetadataValue = NonNullable<ProviderSearchResultItem["metadata"]>[number];

const DESCRIPTION_LIMIT = 1200;
const LISTED_NAMES = 3;

const entities: Readonly<Record<string, string>> = {
	"&lt;": "<",
	"&gt;": ">",
	"&amp;": "&",
	"&#39;": "'",
	"&quot;": '"',
	"&nbsp;": " ",
};

const plainText = (value: unknown) => {
	if (typeof value !== "string") {
		return "";
	}
	const text = value
		.replaceAll(/<[^>]*>|\[\/?[a-z]+(?:=[^\]]*)?\]/gi, " ")
		.replaceAll(/&(?:lt|gt|amp|#39|quot|nbsp);/g, (entity) => entities[entity] ?? entity)
		.replaceAll(/\s+/g, " ")
		.trim();
	return text.length > DESCRIPTION_LIMIT ? `${text.slice(0, DESCRIPTION_LIMIT).trimEnd()}…` : text;
};

/** The people a result is by, enough to tell it from its namesakes. */
export const searchNames = (names: readonly (null | string | undefined)[]) => {
	const listed = names.flatMap((name) => {
		const trimmed = name?.trim() ?? "";
		return trimmed === "" ? [] : [trimmed];
	});
	return listed.slice(0, LISTED_NAMES);
};

export const searchPages = (count: null | number | undefined) =>
	count === null || count === undefined || count <= 0
		? null
		: catalogMessage("search.pages", { count: Math.round(count) });

export const searchMinutes = (minutes: null | number | undefined) =>
	minutes === null || minutes === undefined || minutes <= 0
		? null
		: { minutes: Math.round(minutes) };

/** A search result with only the facts its source knows. */
export const searchItem = (input: {
	readonly title: string;
	readonly externalId: string;
	readonly description?: unknown;
	readonly imageUrl?: null | string | undefined;
	readonly metadata?: readonly (null | undefined | MetadataValue)[];
}): ProviderSearchResultItem => {
	const { title, imageUrl, externalId } = input;
	const description = plainText(input.description);
	const [first, ...rest] = (input.metadata ?? []).filter(
		(value) => value !== null && value !== undefined,
	);
	return {
		title,
		externalId,
		...(imageUrl ? { imageUrl } : {}),
		...(description === "" ? {} : { description }),
		...(first === undefined ? {} : { metadata: [first, ...rest] }),
	};
};
