import { describe, expect, it } from "bun:test";

import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import type { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { Result } from "@ryot-io/plugin-kit/effect";
import { bindRecipe } from "@ryot-io/ryotql-recipes/test-utils";

import { userMediaLibraryRecipe } from "./user-media-library";

const userMediaLibraryResponse = {
	data: {
		mediaLibrary: {
			type: "rows",
			items: [{ entityId: "library-1" }],
			pageInfo: { limit: 2, hasMore: false, nextCursor: null },
		},
	},
} satisfies RyotQLResponse;

describe("user media library recipe", () => {
	it.each(["system", "user"] satisfies readonly PluginPackageReference["scope"][])(
		"keeps the explicit %s package scope in the library query",
		(scope) => {
			const packageId = PluginPackageId.make("test/library");
			const query = bindRecipe(userMediaLibraryRecipe({ scope, packageId, kind: "package" }), {})
				.document.queries.mediaLibrary;
			expect(query?.where).toMatchObject({
				predicates: [
					{
						predicates: [
							{ right: { value: "media-library" }, left: { field: "entitySchemaSlug" } },
							{
								left: { field: "entitySchemaPluginId" },
								right: { type: "pluginId", reference: { scope, packageId, kind: "package" } },
							},
						],
					},
					{ right: { value: "own" }, left: { field: "ownership" } },
				],
			});
		},
	);
	it("builds a user library entity lookup", () => {
		const query = bindRecipe(userMediaLibraryRecipe({ kind: "self" }), {}).document.queries
			.mediaLibrary;
		if (query?.output.type !== "rows") {
			throw new Error("Expected a user library rows query");
		}

		expect(query.from).toEqual({ table: "entity", alias: "mediaLibrary" });
		expect(query.output.pagination).toEqual({ limit: 2 });
		expect(query.where).toEqual({
			type: "and",
			predicates: [
				{
					type: "and",
					predicates: [
						{
							operator: "eq",
							type: "comparison",
							right: { type: "literal", value: "media-library" },
							left: { type: "column", field: "entitySchemaSlug", tableAlias: "mediaLibrary" },
						},
						{
							operator: "eq",
							type: "comparison",
							right: { type: "pluginId", reference: { kind: "self" } },
							left: { type: "column", tableAlias: "mediaLibrary", field: "entitySchemaPluginId" },
						},
					],
				},
				{
					operator: "eq",
					type: "comparison",
					right: { value: "own", type: "literal" },
					left: { type: "column", field: "ownership", tableAlias: "mediaLibrary" },
				},
			],
		});
		expect(query.output.fields).toEqual([
			{ key: "entityId", expr: { field: "id", type: "column", tableAlias: "mediaLibrary" } },
		]);
	});

	it("decodes the user library entity id", () => {
		expect(
			Result.getOrThrow(
				bindRecipe(userMediaLibraryRecipe({ kind: "self" }), {}).decode(userMediaLibraryResponse),
			),
		).toEqual<unknown>({ entityId: "library-1" });
	});

	it("rejects a malformed selected field", () => {
		const response = {
			data: {
				mediaLibrary: { ...userMediaLibraryResponse.data.mediaLibrary, items: [{ entityId: 1 }] },
			},
		};

		expect(
			Result.isFailure(bindRecipe(userMediaLibraryRecipe({ kind: "self" }), {}).decode(response)),
		).toBe(true);
	});

	it("rejects a missing user library", () => {
		const response = {
			data: { mediaLibrary: { ...userMediaLibraryResponse.data.mediaLibrary, items: [] } },
		};
		const decoded = bindRecipe(userMediaLibraryRecipe({ kind: "self" }), {}).decode(response);

		expect(Result.isFailure(decoded)).toBe(true);
		if (Result.isFailure(decoded)) {
			expect(decoded.failure).toMatchObject({
				message: "RyotQL query 'mediaLibrary' is malformed: RyotQL row query returned no rows",
			});
		}
	});
});
