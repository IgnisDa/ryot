import { createFileRoute, redirect } from "@tanstack/react-router";

import { HOME_HREF } from "#/modules/shell/destinations";

export const Route = createFileRoute("/_authenticated/")({
	beforeLoad: () => {
		throw redirect({ replace: true, href: HOME_HREF });
	},
});
