import { PluginDraftClientPageTarget } from "@ryot-io/contract/modules/pages/schemas";
import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";
import { Effect, Schema } from "effect";

import { PagesApi } from "#/api/pages";
import { useClientPageDocument } from "#/modules/pages/documents/state";
import { ClientPagePending } from "#/modules/pages/loading";
import { ClientPageNotice } from "#/modules/pages/notice";

export const Route = createFileRoute("/_authenticated/plugin-preview/$pluginId")({
	gcTime: 0,
	component: PluginPreview,
	loaderDeps: ({ search }) => search,
	pendingComponent: ClientPagePending,
	errorComponent: () => (
		<ClientPageNotice title={kernelMessage("client.route.plugin-preview.unavailable")} />
	),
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
					context.runtime.runSync(PagesApi).prepare(context.scope, { payload: { target } }),
				),
			),
			{ signal: abortController.signal },
		),
});

function PluginPreview() {
	const t = useT();
	const prepared = Route.useLoaderData();
	useClientPageDocument({
		prepared,
		title: t(kernelMessage("client.assistant.plugin-draft.default-name")),
	});
	return null;
}
