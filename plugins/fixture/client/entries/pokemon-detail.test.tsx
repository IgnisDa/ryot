import { afterEach, describe, expect } from "bun:test";

import {
	disposePluginBridges,
	entityLocation,
	entityPageContext,
	mountPluginPage,
} from "@ryot-io/plugin-client-sdk/testing";
import { Effect } from "@ryot-io/plugin-kit/effect";
import { arrayContaining, objectContaining } from "@ryot-io/testing/matchers";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { waitFor } from "@testing-library/dom";
import { it } from "@voila.dev/effect-bun-test";

import { fixtureCatalogs } from "../../tests/client/catalog";
import { fixturePageContext } from "../../tests/client/page-context";
import PokemonDetailPage from "./pokemon-detail";

describe("Pokemon detail page", () => {
	afterEach(disposePluginBridges);

	it.live(
		"queries the entity from the live same-document location",
		() =>
			Effect.gen(function* () {
				const page = mountPluginPage(PokemonDetailPage, {
					catalogs: fixtureCatalogs,
					location: entityLocation("pokemon-1", "pokemon"),
					page: fixturePageContext(
						entityPageContext({
							pluginId: "fixture",
							entityId: "pokemon-1",
							entitySchemaSlug: "pokemon",
							exportName: "pokemon-detail",
						}),
					),
				});
				yield* Effect.promise(() =>
					waitFor(() => expect(page.queryRequests("pokemon")).toHaveLength(1)),
				);

				page.navigate(entityLocation("pokemon-2", "pokemon"), { index: 1, key: "pokemon-2" });
				yield* Effect.promise(() =>
					waitFor(() => expect(page.queryRequests("pokemon")).toHaveLength(2)),
				);
				expect(page.queryRequests("pokemon").map(({ request }) => request.arguments)).toEqual([
					{ entityId: "pokemon-1" },
					{ entityId: "pokemon-2" },
				]);
				for (const { request } of page.queryRequests("pokemon")) {
					expect(request.source.kind).toBe("inline");
					if (request.source.kind !== "inline") {
						throw new Error("Expected inline recipe");
					}
					expect(request.source.document.queries.pokemon).toEqual<unknown>(
						objectContaining({
							where: objectContaining({
								predicates: arrayContaining([
									objectContaining({ right: { name: "entityId", type: "parameter" } }),
								]),
							}),
						}),
					);
				}
			}),
		testTimeout,
	);
});
