import { describe, expect, it } from "bun:test";

import { stampRyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import { bindDocument, validateAuthoredDocument } from "@ryot-io/ryotql/binding";
import { savedViewDataSourceAccess, validateRyotQLDocument } from "@ryot-io/ryotql/validator";
import { Result } from "effect";

import { builtinMediaEntitySchemaSlugs } from "../shared/media-schema-slugs";
import { mediaSavedViews, mediaTrackers } from "./saved-views";

const source = (slug: string) => {
	const view = mediaSavedViews().find((candidate) => candidate.slug === slug);
	const query = view?.dataSources.queries["savedView"];
	if (!view || query?.output.type !== "rows") {
		throw new Error(`Expected ${slug} to have one saved-view rows source`);
	}
	return { view, output: query.output };
};

describe("media saved views", () => {
	it("names each media kind tracker with its view name and leaves supporting pages unnamed", () => {
		const views = mediaSavedViews();
		const named = Object.entries(mediaTrackers).flatMap(([slug, tracker]) =>
			"name" in tracker ? [{ slug, tracker }] : [],
		);
		expect(new Set(named.map(({ tracker }) => tracker.search[0]))).toEqual(
			new Set(builtinMediaEntitySchemaSlugs),
		);
		for (const { slug, tracker } of named) {
			expect(tracker).toMatchObject({
				providerSearch: true,
				name: views.find((view) => view.slug === slug)?.name,
			});
		}
		expect(
			Object.keys(mediaTrackers).filter((slug) => !named.some((entry) => entry.slug === slug)),
		).toEqual([
			"all-people",
			"all-companies",
			"all-book-series",
			"all-movie-series",
			"all-music-albums",
			"all-audiobook-series",
			"all-comic-book-series",
			"all-video-game-franchises",
		]);
	});

	it("selects the show table columns independently of card data", () => {
		const { output } = source("all-shows");

		expect(output.fields.map((selection) => ("key" in selection ? selection.key : null))).toEqual([
			"entityId",
			"image",
			"name",
			"publishYear",
			"productionStatus",
			"userRating",
			"ownerPluginId",
			"entitySchemaSlug",
		]);
		expect(
			output.fields.some((selection) => "key" in selection && selection.key === "images"),
		).toBe(false);
	});

	it("uses the group member artwork fallback in the shared image projection", () => {
		const { output } = source("all-movie-series");
		const image = output.fields.find(
			(selection) => "key" in selection && selection.key === "image",
		);

		expect(JSON.stringify(image)).toContain("movieGroupPresentationCoverMember");
		expect(JSON.stringify(image)).toContain('"purpose"');
	});
	it("builds valid browse and ranked-search documents for every media saved view", () => {
		for (const view of mediaSavedViews()) {
			expect(Object.keys(view.dataSources.queries)).toEqual(["savedView", "librarySearch"]);
			expect(
				validateRyotQLDocument(
					Result.getOrThrow(
						Result.flatMap(
							validateAuthoredDocument(stampRyotQLDocument("media", view.dataSources)),
							(validated) =>
								bindDocument(
									validated,
									{ arguments: { search: "" } },
									{ reportingTimeZone: "UTC", now: new Date("2026-01-01T00:00:00Z") },
								),
						),
					).document,
					savedViewDataSourceAccess,
				).error,
			).toBeNull();
		}
	});

	it("uses credit membership only for All People", () => {
		for (const view of mediaSavedViews()) {
			const dataSources = JSON.stringify(view.dataSources);
			if (view.slug === "all-people") {
				expect(dataSources).toContain('"value":"person-to-book"');
				expect(dataSources).toContain('"value":"person-to-music-group"');
			} else {
				expect(dataSources).not.toContain('"value":"person-to-book"');
			}
		}
	});

	it("orders titles by recent activity, creators by credits and groups by parts", () => {
		const order = (slug: string) => JSON.stringify(source(slug).view.dataSources);
		expect(order("all-movies")).toContain('"path":["lastActivityAt"]');
		expect(order("all-people")).toContain('"function":"countDistinct"');
		expect(order("all-book-series")).toContain('"path":["parts"]');
		expect(source("all-movies").view.settings).not.toHaveProperty("filterFields");
	});
});
