import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	httpSuccess,
	makeProviderTestHost,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeProviderTestHost(provider.manifest);

describe("person.openlibrary sandbox script", () => {
	it("collects deduplicated alternate names, website, bio and dates", () => {
		const host = makeHost(() =>
			httpSuccess({
				birth_date: "1970",
				death_date: "2020",
				name: "Author Name",
				bio: { value: "Bio." },
				personal_name: "A. Name",
				links: [{ url: "https://a.example" }],
				alternate_names: ["Alt One", "Author Name"],
			}),
		);

		return runProviderTest("details", details, { externalId: "OL1A" }, host).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Author Name");
				expect(result.properties).toEqual({
					images: [],
					birthDate: "1970",
					deathDate: "2020",
					description: "Bio.",
					website: "https://a.example",
					sourceUrl: "https://openlibrary.org/authors/OL1A",
					alternateNames: ["A. Name", "Alt One", "Author Name"],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
