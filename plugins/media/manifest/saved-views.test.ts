import { describe, expect, it } from "bun:test";

import { mediaSavedViews } from "./saved-views";

const source = (slug: string) => {
	const view = mediaSavedViews().find((candidate) => candidate.slug === slug);
	const query = view?.dataSources?.queries["savedView"];
	if (!view || query?.output.type !== "rows") {
		throw new Error(`Expected ${slug} to have one saved-view rows source`);
	}
	return { view, output: query.output };
};

describe("media saved views", () => {
	it("uses the group member artwork fallback in the shared image projection", () => {
		const { output } = source("all-movie-series");
		const image = output.fields.find(
			(selection) => "key" in selection && selection.key === "image",
		);

		expect(JSON.stringify(image)).toContain("movieGroupPresentationCoverMember");
		expect(JSON.stringify(image)).toContain('"purpose"');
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
});
