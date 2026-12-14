import { savedViewPath } from "@ryot-io/contract/modules/plugins/navigation";
import { pluginPackageIdFromSegments } from "@ryot-io/contract/schema/brands";
import { pluginSavedViewReferenceRecipe } from "@ryot-io/ryotql-recipes/saved-view-records";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { Effect } from "effect";

import { loadSavedView, SavedViewPage, savedViewRouteOptions } from "../../../-saved-view-page";

export const Route = createFileRoute("/_authenticated/v/p/$publisher/$name/$slug")({
	...savedViewRouteOptions,
	component: PluginSavedView,
	loader: ({ params, context, abortController }) =>
		context.runtime.runPromise(
			Effect.gen(function* () {
				const packageId = pluginPackageIdFromSegments(params);
				const reference = yield* context.ryot.data.query(pluginSavedViewReferenceRecipe, {
					packageId,
					slug: params.slug,
				});
				if (!reference) {
					throw notFound();
				}
				return yield* loadSavedView(
					context.scope,
					reference,
					savedViewPath({ packageId, kind: "plugin", slug: params.slug }),
				);
			}),
			{ signal: abortController.signal },
		),
});

function PluginSavedView() {
	return <SavedViewPage search={Route.useSearch()} loaded={Route.useLoaderData()} />;
}
