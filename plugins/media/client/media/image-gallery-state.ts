import { type MediaImage, mediaImagePurposes } from "../../shared/media-image";

export type GalleryFilter = "all" | MediaImagePurpose;

export type GalleryFilterOption = { readonly count: number; readonly filter: GalleryFilter };

type MediaImagePurpose = MediaImage["purpose"];

export const galleryFilterImages = (images: readonly MediaImage[], filter: GalleryFilter) =>
	filter === "all" ? images : images.filter((image) => image.purpose === filter);

export const galleryFilters = (
	images: readonly MediaImage[],
	providerCount: (purpose: MediaImagePurpose) => number = () => 0,
): readonly GalleryFilterOption[] => {
	const present = mediaImagePurposes.flatMap((filter) => {
		const count = galleryFilterImages(images, filter).length + providerCount(filter);
		return count === 0 ? [] : [{ count, filter }];
	});
	if (present.length < 2) {
		return [];
	}
	return [
		{ filter: "all", count: present.reduce((total, option) => total + option.count, 0) },
		...present,
	];
};

export const galleryTileFit = (filter: GalleryFilter) => {
	if (filter === "logo") {
		return "logo";
	}
	return filter === "all" ? "contain" : "cover";
};

export const galleryTileAspect = (filter: GalleryFilter) => {
	if (filter === "all") {
		return "aspect-3/2";
	}
	if (filter === "cover" || filter === "profile") {
		return "aspect-2/3";
	}
	return filter === "logo" ? "aspect-5/2" : "aspect-video";
};

export const galleryTileColumns = (filter: GalleryFilter, compact: boolean) => {
	const tall = filter === "cover" || filter === "profile";
	if (compact) {
		return tall ? "grid-cols-3" : "grid-cols-2";
	}
	return tall ? "grid-cols-6" : "grid-cols-4";
};

export const galleryStep = (index: number, count: number, direction: 1 | -1) => {
	const next = index + direction;
	if (next < 0 || next >= count) {
		return index;
	}
	return next;
};
