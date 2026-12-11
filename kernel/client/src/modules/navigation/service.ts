import { navigationData, navigationRecipe } from "@ryot-io/ryotql-recipes/navigation";
import { readAllPages } from "@ryot-io/ryotql/paging";
import { Context, Effect, Layer, Schema } from "effect";

import type { KernelRyotClient } from "#/api/ryot-client";

class NavigationLoadError extends Schema.TaggedError<
	NavigationLoadError,
	{ readonly brand: unique symbol }
>()("NavigationLoadError", { cause: Schema.Unknown }) {}

export class NavigationService extends Context.Service<NavigationService>()(
	"@ryot-io/kernel-client/modules/navigation/service/NavigationService",
	{
		make: Effect.sync(() => ({
			load: Effect.fn("NavigationService.load")(
				function* (ryot: KernelRyotClient) {
					const first = yield* ryot.data.query(navigationRecipe, {});
					const savedViews = yield* readAllPages((after) =>
						after === undefined
							? Effect.succeed(first.savedViews)
							: Effect.map(
									ryot.data.query(navigationRecipe, {}, { pages: { savedViews: { after } } }),
									(page) => page.savedViews,
								),
					);
					const collections = yield* readAllPages((after) =>
						after === undefined
							? Effect.succeed(first.collections)
							: Effect.map(
									ryot.data.query(navigationRecipe, {}, { pages: { collections: { after } } }),
									(page) => page.collections,
								),
					);
					return navigationData(savedViews.items, collections.items);
				},
				Effect.mapError((cause) => new NavigationLoadError({ cause })),
			),
		})),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
