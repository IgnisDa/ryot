import { describe, expect, it } from "bun:test";

import type { AuthoredPluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { table } from "@ryot-io/ryotql";

import { libraryLinkExists } from "../shared/entity-selections";
import { mediaPlugin } from "./plugin";

const { calendarSources }: AuthoredPluginManifest = mediaPlugin;

const source = (slug: string) => {
	const found = calendarSources.find((candidate) => candidate.slug === slug);
	if (!found) {
		throw new Error(`Missing calendar source ${slug}`);
	}
	return found;
};

describe("media calendar sources", () => {
	it.each(["show-episodes", "podcast-episodes", "anime-airings", "releases"])(
		"limits %s to the subject's media library",
		(slug) => {
			const { query, subject } = source(slug);
			const predicates = query.where?.type === "and" ? query.where.predicates : [];
			const exists = predicates.find((predicate) => predicate.type === "exists");
			expect(exists).toEqual(
				libraryLinkExists(
					table("entity", subject.entityAlias),
					exists?.type === "exists" ? exists.query.from.alias : "",
					"in-media-library",
				),
			);
		},
	);
});
