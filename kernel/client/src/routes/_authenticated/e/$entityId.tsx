import { EntityId } from "@ryot-io/contract/schema/brands";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { createFileRoute } from "@tanstack/react-router";

import { ClientPagePending } from "#/modules/pages/loading";
import { ClientPageNotice, PageRecovery } from "#/modules/pages/notice";
import { prepareClientPage } from "#/modules/pages/preparation/prepare";

export const Route = createFileRoute("/_authenticated/e/$entityId")({
	staleTime: 30_000,
	component: EntityPage,
	errorComponent: EntityError,
	staticData: { clientPage: true },
	pendingComponent: ClientPagePending,
	loader: ({ params, context, abortController }) =>
		context.runtime.runPromise(
			prepareClientPage(context.scope, {
				kind: "entity",
				entityId: EntityId.make(params.entityId),
			}),
			{ signal: abortController.signal },
		),
});

function EntityError() {
	return <ClientPageNotice title={kernelMessage("client.route.entity.load-failed")} />;
}

function EntityPage() {
	const preparation = Route.useLoaderData();
	if (preparation.kind === "ready") {
		return null;
	}
	if (preparation.reason.code === "entity-not-found") {
		return <ClientPageNotice title={kernelMessage("client.route.entity.not-found")} />;
	}
	if (preparation.reason.code === "entity-detail-page-not-registered") {
		return <ClientPageNotice title={kernelMessage("client.route.entity.page-not-registered")} />;
	}
	return (
		<ClientPageNotice
			action={<PageRecovery />}
			title={kernelMessage("client.route.entity.plugin-unavailable")}
		/>
	);
}
