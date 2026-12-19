import type { ManagedAssetLocator } from "@ryot-io/contract/modules/assets/schemas";
import { PageDraft } from "@ryot-io/contract/modules/publishing/schemas";
import { isObjectRecord, isUnknownArray } from "@ryot-io/ts-utils/predicates";
import { Effect, Schema } from "effect";

const decodeDraft = Schema.decodeUnknownEffect(PageDraft);
const ownWords = new Set(["url", "body", "heading"]);

/** References appear alone or as one part of a field or sort key. */
const mapTokens = (value: unknown, map: (token: string) => string): unknown => {
	if (typeof value === "string") {
		return value.replaceAll(/[^:/]+/g, map);
	}
	if (isUnknownArray(value)) {
		return value.map((item) => mapTokens(item, map));
	}
	return isObjectRecord(value)
		? Object.fromEntries(
				Object.entries(value).map(([key, item]) => [
					key,
					ownWords.has(key) ? item : mapTokens(item, map),
				]),
			)
		: value;
};

/** Everything a page points at in its owner's account, apart from its photos. */
export const draftReferences = ({ sections }: PageDraft) => {
	const found = new Set<string>();
	mapTokens(sections, (token) => {
		found.add(token);
		return token;
	});
	return found;
};

export const draftPhotos = ({ cover, sections }: PageDraft): readonly ManagedAssetLocator[] => [
	...(cover ? [cover] : []),
	...sections.flatMap((section) => (section.kind === "photo" ? [section.image] : [])),
];

/** Points a page at another account's records. A photo without a counterpart is left out. */
export const remapDraft = Effect.fnUntraced(function* (
	{ cover, sections, ...header }: PageDraft,
	references: ReadonlyMap<string, string>,
	photo: (locator: ManagedAssetLocator) => null | ManagedAssetLocator,
) {
	const newCover = cover ? photo(cover) : null;
	return yield* decodeDraft({
		...header,
		...(newCover ? { cover: newCover } : {}),
		sections: sections.flatMap((section) => {
			if (section.kind === "photo") {
				const image = photo(section.image);
				return image ? [{ ...section, image }] : [];
			}
			return [mapTokens(section, (token) => references.get(token) ?? token)];
		}),
	});
});
