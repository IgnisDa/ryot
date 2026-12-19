import { createFileRoute } from "@tanstack/react-router";

import { loadVisitor, VisitorPage } from "#/modules/publishing/visitor";

export const Route = createFileRoute("/@{$handle}_/$path")({
	gcTime: 0,
	preload: false,
	component: Page,
	loader: ({ context, location }) => loadVisitor(context, location),
});
function Page() {
	return <VisitorPage page={Route.useLoaderData()} />;
}
