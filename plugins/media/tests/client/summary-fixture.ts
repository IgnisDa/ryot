import { Result } from "@ryot-io/plugin-kit/effect";
import type { Recipe } from "@ryot-io/plugin-kit/ryotql";
import type { PropertySchema } from "@ryot-io/plugin-kit/schema";

import type { MediaImage } from "../../shared/media-image";
import { rowsResult } from "./query-result-fixture";

const singleRow = (items: readonly unknown[]) =>
	rowsResult(items, { limit: 1, hasMore: false, nextCursor: null });

export const decodeMediaSummaryResult = <Data>(
	recipe: { decode: Recipe<Data, PropertySchema>["decode"] },
	input: {
		readonly summary: readonly Record<string, unknown>[];
		readonly requested: readonly Record<string, unknown>[];
	},
) =>
	Result.getOrThrow(
		recipe.decode({
			data: { summary: singleRow(input.summary), requested: singleRow(input.requested) },
		}),
	);

export const artworkSummaryFixture = (
	images: readonly MediaImage[],
	purpose: MediaImage["purpose"] = "cover",
) => ({
	imageCount: images.length,
	firstPreviewImage: images[0] ?? null,
	secondPreviewImage: images[1] ?? null,
	assetStatus: { state: "idle", availability: "none" },
	image: images.find((image) => image.purpose === purpose) ?? images[0] ?? null,
	backdropPreviewImage: images.find((image) => image.purpose === "backdrop") ?? null,
});
