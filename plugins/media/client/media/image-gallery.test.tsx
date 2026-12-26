import { afterEach, describe, expect, it } from "bun:test";

import type { EntityUpdate, EntityWatch, RyotClientAdapter } from "@ryot-io/plugin-client-sdk";
import { Effect } from "@ryot-io/plugin-kit/effect";
import type { EnrichmentState } from "@ryot-io/plugin-kit/schema";
import { getByRole, getByText, queryByRole, queryByText, waitFor } from "@testing-library/dom";
import { act, createRef } from "react";

import type { MediaImage } from "../../shared/media-image";
import type { MediaOverviewRows } from "../../shared/media-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { galleryPageData } from "../../tests/client/gallery-fixture";
import { emptyShowOverview } from "../../tests/client/show/overview-fixture";
import { decodeShowSummary } from "../../tests/client/show/summary-fixture";
import { artworkSummaryFixture } from "../../tests/client/summary-fixture";
import {
	clickRyotElement,
	flushRyotClient,
	mountRyotClient,
	pressRyotKey,
} from "../../tests/client/test-support";
import { MediaImageGallery } from "./image-gallery";
import {
	MediaOverview,
	MediaOverviewRelations,
	type MediaOverviewRelationsRender,
} from "./overview";
import { mediaRelationsAreEmpty } from "./overview-state";

const noopAdapter = { query: () => Effect.succeed({}) };

const relationsRender: MediaOverviewRelationsRender<MediaOverviewRows> = ({ overview }) => (
	<MediaOverviewRelations
		compact
		aspect="portrait"
		overview={overview}
		peopleAction={null}
		copy={{
			people: catalogMessage("credits.cast-crew"),
			notice: catalogMessage("credits.notice.movie"),
			companies: catalogMessage("credits.production-companies"),
		}}
	/>
);

const remote = (index: number, purpose: MediaImage["purpose"]): MediaImage => ({
	purpose,
	type: "remote",
	url: `https://images.test/${index}.jpg`,
});

const twelveImages = [
	...Array.from({ length: 9 }, (_, index) => remote(index, "backdrop")),
	remote(9, "cover"),
	remote(10, "cover"),
	remote(11, "logo"),
];

const dialog = (name: string) => {
	const found = Array.from(document.body.querySelectorAll<HTMLElement>('[role="dialog"]')).find(
		(element) => element.getAttribute("aria-label") === name,
	);
	if (found === undefined) {
		throw new Error(`Expected a dialog labelled ${name}`);
	}
	return found;
};

const tiles = () =>
	Array.from(dialog("Dark images").querySelectorAll<HTMLElement>('[aria-label^="View image"]'));

const tile = (index: number) => {
	const found = tiles()[index];
	if (found === undefined) {
		throw new Error(`Expected a tile at ${index}`);
	}
	return found;
};

const railImages = (container: HTMLElement) => {
	const section = Array.from(container.querySelectorAll("section")).find(
		(element) => element.querySelector("h2")?.textContent === "Images",
	);
	if (section === undefined) {
		throw new Error("Expected the Images section");
	}
	return section.querySelectorAll("img");
};

const chip = (label: string) => {
	const found = Array.from(dialog("Dark images").querySelectorAll('[role="radio"]')).find(
		(element) => element.textContent.startsWith(label),
	);
	if (found === undefined) {
		throw new Error(`Expected a ${label} chip`);
	}
	return found;
};

const COMPLETE = { state: "succeeded", availability: "complete" } as const;

const mountOverview = (
	images: readonly MediaImage[],
	adapter: Partial<RyotClientAdapter>,
	assetStatus: EnrichmentState = COMPLETE,
) =>
	mountRyotClient(
		{ watchEntities: () => ({ update: () => undefined, dispose: () => undefined }), ...adapter },
		<MediaOverview
			compact
			safeAreaTop={0}
			aspect="portrait"
			relations={relationsRender}
			isEmpty={mediaRelationsAreEmpty}
			refreshOverview={() => undefined}
			noticeTitle={catalogMessage("credits.cast-crew")}
			overview={{ status: "ready", overview: emptyShowOverview() }}
			media={decodeShowSummary({ name: "Dark", ...artworkSummaryFixture(images), assetStatus })}
		/>,
	);

const mountGallery = (compact: boolean) =>
	mountRyotClient(
		noopAdapter,
		<MediaImageGallery
			name="Dark"
			safeAreaTop={59}
			compact={compact}
			images={twelveImages}
			triggerRef={createRef()}
			onClose={() => undefined}
		/>,
	);

afterEach(() => {
	document.body.innerHTML = "";
});

describe("MediaImageGallery", () => {
	it("requests provider artwork only after opening and loads the next page on demand", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const images = [
					...twelveImages,
					...Array.from({ length: 100 }, (_, index) => remote(index + 12, "cover")),
				];
				const galleryCursors: (string | undefined)[] = [];
				const { unmount, container } = mountOverview(images, {
					query: (request) =>
						Effect.sync(() => {
							const after = request.pages?.["images"]?.after;
							galleryCursors.push(after);
							return galleryPageData({ after, images, assetStatus: COMPLETE });
						}),
				});

				expect(railImages(container)).toHaveLength(2);
				expect(galleryCursors).toHaveLength(0);

				clickRyotElement(getByRole(container, "button", { name: "View all images" }));

				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() => waitFor(() => expect(tiles()).toHaveLength(12)));
				expect(galleryCursors).toEqual([undefined]);
				expect(dialog("Dark images").textContent).toContain("112 images");

				clickRyotElement(getByRole(dialog("Dark images"), "button", { name: "Load more" }));
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() => waitFor(() => expect(tiles()).toHaveLength(24)));
				expect(galleryCursors).toEqual([undefined, "12"]);
				unmount();
			}),
		));

	it("shows the held cover while the opened gallery fetches the rest", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const interests: EntityWatch[] = [];
				const listeners = new Set<(update: EntityUpdate) => void>();
				let held = galleryPageData({
					images: [remote(9, "cover")],
					assetStatus: { state: "running", availability: "partial" },
				});
				const { advance, unmount, container } = mountOverview(
					[remote(9, "cover")],
					{
						query: () => Effect.sync(() => held),
						watchEntities: (interest, onUpdate) => {
							interests.push(interest);
							listeners.add(onUpdate);
							return {
								update: (next) => interests.push(next),
								dispose: () => listeners.delete(onUpdate),
							};
						},
					},
					{ state: "idle", availability: "partial" },
				);
				expect(interests.flatMap(({ assets = [] }) => assets)).toEqual([]);

				clickRyotElement(getByRole(container, "button", { name: "View all images" }));
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() => waitFor(() => expect(tiles()).toHaveLength(1)));
				expect(interests.at(-1)?.assets).toEqual(["show-1"]);
				expect(getByText(dialog("Dark images"), "Loading images…")).toBeDefined();

				held = galleryPageData({ images: twelveImages, assetStatus: COMPLETE });
				act(() => {
					for (const listener of listeners) {
						listener({ entityId: "show-1", reason: "enrichment-updated" });
					}
				});
				yield* Effect.promise(() => advance(250));
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() => waitFor(() => expect(tiles()).toHaveLength(12)));
				expect(queryByText(dialog("Dark images"), "Loading images…")).toBeNull();
				unmount();
			}),
		));

	it("keeps the held images after a failed fetch and retries only when asked", () =>
		Effect.runPromise(
			Effect.gen(function* () {
				const requests: unknown[] = [];
				const { unmount, container } = mountOverview(
					[remote(9, "cover")],
					{
						requestEnrichment: (request) =>
							Effect.sync(() => {
								requests.push(request);
								return { enrichmentRequestId: "enrichment-job" };
							}),
						query: () =>
							Effect.succeed(
								galleryPageData({
									images: [remote(9, "cover")],
									assetStatus: { state: "failed", availability: "partial" },
								}),
							),
					},
					{ state: "failed", availability: "partial" },
				);
				clickRyotElement(getByRole(container, "button", { name: "View all images" }));
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() => waitFor(() => expect(tiles()).toHaveLength(1)));
				expect(dialog("Dark images").textContent).toContain("Couldn't load images.");
				expect(requests).toEqual([]);

				clickRyotElement(getByRole(dialog("Dark images"), "button", { name: "Try again" }));
				yield* Effect.promise(() =>
					waitFor(() =>
						expect(requests).toEqual([
							{ action: "retry", entityId: "show-1", operation: "assets", pluginId: "media-owner" },
						]),
					),
				);
				unmount();
			}),
		));

	it("offers no gallery when the cover is the only image there is", () => {
		const { unmount, container } = mountOverview([remote(9, "cover")], {}, COMPLETE);
		expect(queryByRole(container, "button", { name: "View all images" })).toBeNull();
		unmount();
	});

	it("pages with the arrow keys and stops at both ends", () => {
		const { unmount } = mountGallery(false);

		clickRyotElement(tile(0));
		expect(dialog("Image 1 of 12").textContent).toContain("1 / 12");

		pressRyotKey("ArrowLeft");
		expect(dialog("Image 1 of 12").textContent).toContain("1 / 12");

		pressRyotKey("ArrowRight");
		expect(dialog("Image 2 of 12").textContent).toContain("2 / 12");
		expect(dialog("Image 2 of 12").innerHTML).toContain("images.test/1.jpg");

		pressRyotKey("End");
		expect(dialog("Image 12 of 12").textContent).toContain("12 / 12");
		expect(dialog("Image 12 of 12").innerHTML).toContain("images.test/11.jpg");

		pressRyotKey("ArrowRight");
		expect(dialog("Image 12 of 12").textContent).toContain("12 / 12");
		unmount();
	});

	it("pages only within the active filter", () => {
		const { unmount } = mountGallery(false);

		clickRyotElement(chip("Covers"));
		clickRyotElement(tile(0));

		expect(dialog("Image 1 of 2").textContent).toContain("1 / 2");
		expect(dialog("Image 1 of 2").innerHTML).toContain("images.test/9.jpg");

		pressRyotKey("ArrowRight");
		expect(dialog("Image 2 of 2").textContent).toContain("2 / 2");
		expect(dialog("Image 2 of 2").innerHTML).toContain("images.test/10.jpg");

		pressRyotKey("ArrowRight");
		expect(dialog("Image 2 of 2").textContent).toContain("2 / 2");
		unmount();
	});

	it("returns focus to the tile the lightbox was opened from", () => {
		const { unmount } = mountGallery(true);
		const opened = tile(4);

		clickRyotElement(opened);
		pressRyotKey("Escape");
		return Effect.runPromise(
			Effect.promise(() => waitFor(() => expect(document.activeElement).toBe(opened))).pipe(
				Effect.ensuring(Effect.sync(unmount)),
			),
		);
	});
});
