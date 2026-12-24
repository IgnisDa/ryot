import type { EnrichmentState } from "@ryot-io/plugin-kit/schema";

import type { MediaImage } from "../../shared/media-image";
import { rowsResult } from "./query-result-fixture";

const GALLERY_PAGE_LIMIT = 12;

export const galleryPageData = (input: {
	readonly after?: string | undefined;
	readonly assetStatus: EnrichmentState;
	readonly images: readonly MediaImage[];
}) => {
	const offset = Number(input.after ?? 0);
	const next = offset + GALLERY_PAGE_LIMIT;
	const hasMore = next < input.images.length;
	const purposes = [...new Set(input.images.map(({ purpose }) => purpose))].sort();
	return {
		data: {
			subject: rowsResult([{ images: null, assetStatus: input.assetStatus }], {
				limit: 1,
				hasMore: false,
				nextCursor: null,
			}),
			images: rowsResult(
				input.images.slice(offset, next).map((image) => ({ image })),
				{ hasMore, limit: GALLERY_PAGE_LIMIT, nextCursor: hasMore ? String(next) : null },
			),
			counts: {
				type: "aggregate" as const,
				pageInfo: { limit: 7, hasMore: false, nextCursor: null },
				items: purposes.map((purpose) => ({
					purpose,
					count: input.images.filter((image) => image.purpose === purpose).length,
				})),
			},
		},
	};
};
