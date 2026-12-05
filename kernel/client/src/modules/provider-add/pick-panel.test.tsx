import { describe, expect } from "bun:test";

import type {
	SearchProviderEntitiesBody,
	SearchProviderEntitiesResponse,
} from "@ryot-app/contract/modules/entity-providers/schemas";
import { EntityId, EntitySchemaSlug, SandboxProviderId } from "@ryot-app/contract/schema/brands";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { it } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import {
	testI18nWrapper,
	testMessage,
	testMessageCatalog,
} from "#/modules/i18n/provider.test-support";
import { EntityPickPanel } from "#/modules/provider-add/pick-panel";
import type { ProviderSearchSummary } from "#/modules/provider-add/service";

const wrapper = testI18nWrapper([testMessageCatalog("Catalog")]);

const schemaSlug = EntitySchemaSlug.make("target");
const providerId = SandboxProviderId.make("catalog");
const provider: ProviderSearchSummary = {
	providerId,
	providerSlug: "catalog",
	searchOptionsSchema: null,
	rootEntitySchemaSlug: schemaSlug,
	providerName: testMessage("Catalog"),
};
const emptyPage = { items: [], pageInfo: { limit: 30, hasMore: false, nextCursor: null } };

const searchResponse: SearchProviderEntitiesResponse = {
	providerId,
	rootEntitySchemaSlug: schemaSlug,
	providerName: testMessage("Catalog"),
	details: { totalItems: 2, nextPage: null },
	items: [
		{ title: "Teapot", externalId: "teapot" },
		{ title: "Teacup", externalId: "teacup" },
	],
};

const renderPanel = ({
	selected,
	...overrides
}: { readonly selected: EntityId[] } & Partial<Parameters<typeof EntityPickPanel>[0]>) =>
	render(
		<EntityPickPanel
			initialQuery="tea"
			onClose={() => undefined}
			selectedProviderId={undefined}
			onSelectProvider={() => undefined}
			search={() => Effect.succeed(searchResponse)}
			loadEntities={() => Effect.succeed(emptyPage)}
			onSelect={(entityId) => selected.push(entityId)}
			providers={{ status: "ready", providers: [provider] }}
			importEntity={() => Effect.die(new Error("not used"))}
			loadMaterialized={() => Effect.succeed(new Set<string>())}
			{...overrides}
		/>,
		{ wrapper: wrapper },
	);

describe("entity pick panel", () => {
	it.live(
		"lists visible entities for the query and selects one",
		() =>
			Effect.gen(function* () {
				const selected: EntityId[] = [];
				const queries: string[] = [];
				renderPanel({
					selected,
					providers: { providers: [], status: "ready" },
					loadEntities: (input) => {
						queries.push(input.query);
						return Effect.succeed({
							...emptyPage,
							items: [{ name: "Teapot", id: EntityId.make("entity-teapot") }],
						});
					},
				});

				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Teapot" })),
				);

				expect(queries).toEqual(["tea"]);
				expect(selected).toEqual([EntityId.make("entity-teapot")]);
				expect(screen.queryByRole("button", { name: /^Create/ })).toBeNull();
			}),
		testTimeout,
	);

	it.live(
		"hides provider results that are already materialized",
		() =>
			Effect.gen(function* () {
				const lookups: unknown[] = [];
				const searches: SearchProviderEntitiesBody[] = [];
				renderPanel({
					selected: [],
					search: (payload) => {
						searches.push(payload);
						return Effect.succeed(searchResponse);
					},
					loadMaterialized: (input) => {
						lookups.push(input);
						return Effect.succeed(new Set(["teapot"]));
					},
				});

				yield* Effect.promise(() => screen.findByRole("button", { name: "Add Teacup" }));

				expect(screen.queryByText("Teapot")).toBeNull();
				expect(searches).toMatchObject([{ page: 1, providerId, query: "tea" }]);
				expect(lookups).toContainEqual({ providerId, externalIds: ["teapot", "teacup"] });
			}),
		testTimeout,
	);

	it.live(
		"imports a provider result and selects the imported entity",
		() =>
			Effect.gen(function* () {
				const selected: EntityId[] = [];
				const imports: string[] = [];
				renderPanel({
					selected,
					importEntity: (input) => {
						imports.push(input.externalId);
						return Effect.succeed({ status: "imported", entityId: EntityId.make("entity-teacup") });
					},
				});

				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: "Add Teacup" })),
				);

				yield* Effect.promise(() =>
					waitFor(() => expect(selected).toEqual([EntityId.make("entity-teacup")])),
				);
				expect(imports).toEqual(["teacup"]);
			}),
		testTimeout,
	);

	it.live(
		"offers creation from the trimmed query only when a create handler is supplied",
		() =>
			Effect.gen(function* () {
				const created: string[] = [];
				renderPanel({
					selected: [],
					initialQuery: "  Tea Tray ",
					onCreate: (query) => created.push(query),
				});

				fireEvent.click(
					yield* Effect.promise(() => screen.findByRole("button", { name: 'Create "Tea Tray"' })),
				);

				expect(created).toEqual(["Tea Tray"]);
			}),
		testTimeout,
	);
});
