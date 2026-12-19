import { createFileRoute } from "@tanstack/react-router";

import { loadVisitor, VisitorPage } from "#/modules/publishing/visitor";

export const Route = createFileRoute("/s/$page")({
	gcTime: 0,
	preload: false,
	component: Page,
	loader: ({ params, context, location }) => loadVisitor(context, location, params.page),
});
function Page() {
	return <VisitorPage page={Route.useLoaderData()} />;
}
