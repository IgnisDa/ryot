import { afterEach, describe, expect, it } from "bun:test";

import { Effect } from "@ryot-app/plugin-client-sdk/effect";
import { getByRole, waitFor } from "@testing-library/dom";
import { createRef } from "react";

import type { MediaImage } from "../../shared/media-image";
import type { MediaOverviewRows } from "../../shared/media-recipes";
import { catalogMessage } from "../../shared/messages.generated";
import { rowsResult } from "../../tests/client/query-result-fixture";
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
		aspect="poster"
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
				const { unmount, container } = mountRyotClient(
					{
						watchEntities: () => ({ update: () => undefined, dispose: () => undefined }),
						query: (request) =>
							Effect.sync(() => {
								const after = request.pages?.["images"]?.after;
								galleryCursors.push(after);
								const offset = after === "gallery-next" ? 12 : 0;
								return {
									data: {
										authored: rowsResult([], { limit: 1, hasMore: false, nextCursor: null }),
										images: rowsResult(
											images.slice(offset, offset + 12).map((image) => ({ image })),
											{
												limit: 12,
												hasMore: offset === 0,
												nextCursor: offset === 0 ? "gallery-next" : null,
											},
										),
										counts: {
											type: "aggregate",
											pageInfo: { limit: 7, hasMore: false, nextCursor: null },
											items: [
												{ count: 9, purpose: "backdrop" },
												{ count: 102, purpose: "cover" },
												{ count: 1, purpose: "logo" },
											],
										},
									},
								};
							}),
					},
					<MediaOverview
						compact
						safeAreaTop={0}
						relations={relationsRender}
						isEmpty={mediaRelationsAreEmpty}
						refreshOverview={() => undefined}
						noticeTitle={catalogMessage("credits.cast-crew")}
						loadingDetail={catalogMessage("overview.loading.show")}
						overview={{ status: "ready", overview: emptyShowOverview() }}
						media={decodeShowSummary({ name: "Dark", ...artworkSummaryFixture(images) })}
					/>,
				);

				expect(railImages(container)).toHaveLength(2);
				expect(galleryCursors).toHaveLength(0);

				const trigger = Array.from(container.querySelectorAll("button")).find(
					(element) => element.textContent === "View all images",
				);
				if (trigger === undefined) {
					throw new Error("Expected the View all images button");
				}
				clickRyotElement(trigger);

				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() => waitFor(() => expect(tiles()).toHaveLength(12)));
				expect(galleryCursors).toEqual([undefined]);
				expect(dialog("Dark images").textContent).toContain("112 images");

				clickRyotElement(getByRole(dialog("Dark images"), "button", { name: "Load more" }));
				yield* Effect.promise(() => flushRyotClient());
				yield* Effect.promise(() => waitFor(() => expect(tiles()).toHaveLength(24)));
				expect(galleryCursors).toEqual([undefined, "gallery-next"]);
				unmount();
			}),
		));

	it("narrows the grid to the selected purpose", () => {
		const { unmount } = mountGallery(true);

		expect(tiles()).toHaveLength(12);

		clickRyotElement(chip("Covers"));

		expect(tiles()).toHaveLength(2);
		expect(dialog("Dark images").textContent).toContain("2 images");
		unmount();
	});

	it("keeps compact gallery controls below the top safe area", () => {
		const { unmount } = mountGallery(true);
		const close = dialog("Dark images").querySelector<HTMLElement>(
			'button[aria-label="Close images"]',
		);

		expect(close?.parentElement?.style.paddingTop).toBe("75px");

		clickRyotElement(tile(0));
		const lightboxClose = dialog("Image 1 of 12").querySelector<HTMLElement>(
			'button[aria-label="Close image"]',
		);
		expect(lightboxClose?.parentElement?.style.paddingTop).toBe("71px");
		unmount();
	});

	it("opens the lightbox on the tile that was clicked", () => {
		const { unmount } = mountGallery(true);

		clickRyotElement(tile(11));

		expect(dialog("Image 12 of 12").textContent).toContain("12 / 12");
		expect(dialog("Image 12 of 12").textContent).toContain("logo");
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
		expect(dialog("Image 2 of 12").textContent).toContain("backdrop");

		pressRyotKey("End");
		expect(dialog("Image 12 of 12").textContent).toContain("12 / 12");
		expect(dialog("Image 12 of 12").textContent).toContain("logo");

		pressRyotKey("ArrowRight");
		expect(dialog("Image 12 of 12").textContent).toContain("12 / 12");
		unmount();
	});

	it("pages only within the active filter", () => {
		const { unmount } = mountGallery(false);

		clickRyotElement(chip("Covers"));
		clickRyotElement(tile(0));

		expect(dialog("Image 1 of 2").textContent).toContain("1 / 2");
		expect(dialog("Image 1 of 2").textContent).toContain("cover");

		pressRyotKey("ArrowRight");
		expect(dialog("Image 2 of 2").textContent).toContain("2 / 2");
		expect(dialog("Image 2 of 2").textContent).toContain("cover");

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
