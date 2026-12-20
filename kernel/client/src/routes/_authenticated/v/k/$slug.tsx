import { savedViewPath } from "@ryot-io/contract/modules/plugins/navigation";
import { createFileRoute } from "@tanstack/react-router";

import { loadSavedView } from "#/modules/pages/preparation/saved-view";

import { savedViewRouteOptions } from "../-saved-view-page";

export const Route = createFileRoute("/_authenticated/v/k/$slug")({
	...savedViewRouteOptions,
	component: () => null,
	loader: ({ params, context, abortController }) => {
		const reference = { kind: "kernel", slug: params.slug } as const;
		return context.runtime.runPromise(
			loadSavedView(context.scope, reference, savedViewPath(reference)),
			{ signal: abortController.signal },
		);
	},
});
