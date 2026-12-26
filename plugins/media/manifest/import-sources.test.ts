import { expect, it } from "bun:test";

import { assert } from "@ryot-io/testing/assert";

import { mediaImportSources } from "../backend/imports/sources";

const sources = new Map(mediaImportSources.map((source) => [source.slug, source]));
type MediaImportSource = (typeof mediaImportSources)[number];

function assertSourceSlug<Slug extends MediaImportSource["slug"]>(
	source: MediaImportSource,
	slug: Slug,
): asserts source is Extract<MediaImportSource, { readonly slug: Slug }> {
	assert(source.slug === slug);
}

const sourceBySlug = <Slug extends MediaImportSource["slug"]>(slug: Slug) => {
	const source = sources.get(slug);
	assert(source);
	assertSourceSlug(source, slug);
	return source;
};

it("declares URL and secret metadata for connection sources", () => {
	for (const slug of ["plex", "audiobookshelf", "media_tracker"] as const) {
		const fields = sourceBySlug(slug).inputSchema.fields;
		expect(fields.apiUrl).toMatchObject({
			format: { kind: "server-url" },
			validation: { required: true },
		});
		expect(fields.apiKey).toMatchObject({ secret: true, validation: { required: true } });
		expect(fields.allowInsecureConnections).toMatchObject({ type: "boolean" });
	}
	const jellyfin = sourceBySlug("jellyfin").inputSchema.fields;
	expect(jellyfin.apiUrl).toMatchObject({
		format: { kind: "server-url" },
		validation: { required: true },
	});
	expect(jellyfin.username).toMatchObject({ validation: { required: true } });
	expect(jellyfin.password).toMatchObject({ secret: true, validation: { minLength: 1 } });
});
