import { navigationRecipe } from "@ryot-io/ryotql-recipes/navigation";
import { randomUuid } from "@ryot-io/testing/random";
import { Effect } from "effect";

import {
	createAuthenticatedClient,
	createCollection,
	createPluginEntitySchema,
	executeRyotQLRecipe,
	installTestDefinitions,
	testPluginSavedViews,
} from "~/fixtures/kernel";
import { describe, expect, it } from "~/support/effect-test";

describe("RyotQL navigation", () => {
	it.live("returns focused navigation data with user-scoped built-in views and collections", () =>
		Effect.gen(function* () {
			const first = yield* createAuthenticatedClient();
			const second = yield* createAuthenticatedClient();
			const firstSlug = `first-nav-${yield* randomUuid}`;
			const secondSlug = `second-nav-${yield* randomUuid}`;
			const firstSchema = yield* createPluginEntitySchema(first.client, {
				schemaName: `First Nav Schema ${yield* randomUuid}`,
			});
			const secondSchema = yield* createPluginEntitySchema(second.client, {
				schemaName: `Second Nav Schema ${yield* randomUuid}`,
			});
			yield* installTestDefinitions({
				client: first.client,
				pluginSlug: firstSchema.pluginSlug,
				...testPluginSavedViews({ slug: firstSlug, name: "First Private View" }),
			});
			yield* installTestDefinitions({
				client: second.client,
				pluginSlug: secondSchema.pluginSlug,
				...testPluginSavedViews({ slug: secondSlug, name: "Second Private View" }),
			});
			const firstCollection = yield* createCollection(first.client, {
				name: `First Navigation Collection ${yield* randomUuid}`,
			});
			const secondCollection = yield* createCollection(second.client, {
				name: `Second Navigation Collection ${yield* randomUuid}`,
			});

			const data = yield* executeRyotQLRecipe(first.client, navigationRecipe, {});
			const viewSlugs = data.savedViews.items.map((item) => item.slug);
			expect(viewSlugs).toContain("collections");
			expect(viewSlugs).toContain("all-books");
			expect(viewSlugs).toContain(firstSlug);
			expect(viewSlugs).not.toContain(secondSlug);

			const collectionIds = data.collections.items.map((item) => item.id);
			expect(collectionIds).toContain(firstCollection.id);
			expect(collectionIds).not.toContain(secondCollection.id);
		}),
	);
});
