import { PluginDraftClientPageTarget } from "@ryot-io/contract/modules/pages/schemas";
import { createFileRoute } from "@tanstack/react-router";
import { Effect, Schema } from "effect";

import { runHostGroup } from "#/host-services";
import { ClientPagePending } from "#/modules/pages/loading";
import { PageLoadError } from "#/modules/pages/notice";

export const Route = createFileRoute("/_authenticated/plugin-preview/$pluginId")({
	gcTime: 0,
	component: () => null,
	errorComponent: PageLoadError,
	staticData: { clientPage: true },
	loaderDeps: ({ search }) => search,
	pendingComponent: ClientPagePending,
	validateSearch: (search) => ({
		draftRevision: Number(search.draftRevision),
		path: typeof search.path === "string" ? search.path : "/",
		revisionId: typeof search.revisionId === "string" ? search.revisionId : "",
	}),
	loader: ({ deps, params, context, abortController }) =>
		context.runtime.runPromise(
			Schema.decodeUnknownEffect(PluginDraftClientPageTarget)({
				...deps,
				kind: "plugin-draft",
				pluginId: params.pluginId,
			}).pipe(
				Effect.flatMap((target) =>
					runHostGroup(context, "pages", (group) => group.prepare({ payload: { target } })),
				),
				Effect.map((prepared) => ({ clientPage: { prepared, savedView: null } })),
			),
			{ signal: abortController.signal },
		),
});
