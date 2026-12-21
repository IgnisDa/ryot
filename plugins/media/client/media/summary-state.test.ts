import { describe, expect, it } from "bun:test";

import { decodeShowSummary } from "../../tests/client/show/summary-fixture";
import { mediaGalleryPreview } from "./summary-state";

describe("media summary state", () => {
	it("uses the bounded preview and deduplicates a repeated backdrop", () => {
		expect(mediaGalleryPreview(decodeShowSummary()).map((image) => image.purpose)).toEqual([
			"backdrop",
			"cover",
		]);
	});

	it("holds canonical poster thumbnails while localized artwork is pending", () => {
		const media = decodeShowSummary({
			translationStatus: { state: "idle", availability: "missing" },
		});
		expect(mediaGalleryPreview(media).map((image) => image.purpose)).toEqual(["backdrop"]);
		expect(
			mediaGalleryPreview({
				...media,
				translationStatus: { state: "failed", availability: "missing" },
			}),
		).toHaveLength(2);
		const localized = {
			type: "remote",
			purpose: "cover",
			url: "https://images.test/localized.jpg",
		} as const;
		expect(
			mediaGalleryPreview({
				...media,
				image: localized,
				translationStatus: { state: "succeeded", availability: "complete" },
			}),
		).toMatchObject([{ purpose: "backdrop" }, localized]);
	});
});
