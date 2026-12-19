import { createFileRoute } from "@tanstack/react-router";

import { SharedPagesScreen } from "#/modules/publishing/pages";

export const Route = createFileRoute("/_authenticated/shared-pages/")({
	component: SharedPagesScreen,
});
