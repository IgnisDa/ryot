import type { MediaGroupMemberUnit, MediaText } from "../messages";

export type MediaCursorPage<Item> = {
	readonly items: readonly Item[];
	readonly pageInfo: { readonly hasMore?: boolean; readonly nextCursor: null | string };
};

type MediaCursorPageKind = "credits" | "episodes" | "activities" | MediaGroupMemberUnit;

export const mediaCursorPageError = (text: MediaText, kind: MediaCursorPageKind) => ({
	title: text("cursor.error-title", { kind }),
});
