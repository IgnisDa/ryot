import { describe, expect, it } from "bun:test";

import { Effect } from "@ryot-io/plugin-kit/effect";

import {
	httpSuccess,
	makeProviderTestHost,
	providerCache,
	providerConfig,
	runProviderTest,
} from "../../../../tests/backend/provider-test-host";
import provider from "./provider.sandbox";
import { details } from "./shared";

const makeHost = makeProviderTestHost(provider.manifest, {
	...providerCache("Bearer test-token"),
	getPluginConfig: providerConfig("test-api-key"),
});

describe("company.tvdb sandbox script", () => {
	it("maps movies and series into outgoing authoritative groups", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					name: "Studio",
					series: [{ id: "3", name: "Show" }],
					movies: [{ id: 2, name: "Film" }, { tvdb_id: "4", title: "Sequel" }, { id: 6 }],
				},
			}),
		);

		return runProviderTest("details", details, { externalId: "1" }, host).pipe(
			Effect.map((result) => {
				expect(result.relatedEntityGroups).toEqual([
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "company-to-movie",
						entities: [
							{
								name: "Film",
								externalId: "2",
								providerSlug: "movie.tvdb",
								relationshipProperties: { roles: [] },
							},
							{
								name: "Sequel",
								externalId: "4",
								providerSlug: "movie.tvdb",
								relationshipProperties: { roles: [] },
							},
							{
								externalId: "6",
								name: "Loading...",
								providerSlug: "movie.tvdb",
								relationshipProperties: { roles: [] },
							},
						],
					},
					{
						direction: "outgoing",
						synchronization: "additive",
						coverage: { status: "complete" },
						relationshipSchemaSlug: "company-to-show",
						entities: [
							{
								name: "Show",
								externalId: "3",
								providerSlug: "show.tvdb",
								relationshipProperties: { roles: [] },
							},
						],
					},
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("collects aliases from strings and name records, image and headquarters", () => {
		const host = makeHost(() =>
			httpSuccess({
				data: {
					name: "Studio",
					country: "United States",
					primaryImage: "https://img.example/logo.png",
					aliases: ["First", { name: "Second" }, { name: "   " }, { code: "x" }],
				},
			}),
		);

		return runProviderTest("details", details, { externalId: "1" }, host).pipe(
			Effect.map((result) => {
				expect(result.name).toBe("Studio");
				expect(result.properties).toEqual({
					headquarters: "United States",
					alternateNames: ["First", "Second"],
					images: [{ type: "remote", purpose: "logo", url: "https://img.example/logo.png" }],
				});
				return undefined;
			}),
			Effect.runPromise,
		);
	});

	it("searches companies and falls back to primaryImage for the image", () => {
		const host = makeHost(() =>
			httpSuccess({
				links: { next: null, total_items: 1 },
				data: [{ tvdb_id: "10", name: "Studio", primaryImage: "https://img.example/p.png" }],
			}),
		);

		return runProviderTest(
			"search",
			provider.operations.search,
			{ page: 1, pageSize: 20, query: "studio" },
			host,
		).pipe(
			Effect.map((result) => {
				expect(result.items).toEqual([
					{ title: "Studio", externalId: "10", imageUrl: "https://img.example/p.png" },
				]);
				return undefined;
			}),
			Effect.runPromise,
		);
	});
});
