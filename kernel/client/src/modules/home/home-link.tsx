import { useNavigate } from "@tanstack/react-router";
import type { ComponentProps } from "react";

import { useUsagePlace } from "#/modules/analytics/place";
import { activateLink } from "#/modules/navigation/link-activation";

export function HomeLink(props: ComponentProps<"a"> & { readonly href: string }) {
	const navigate = useNavigate();
	const ryotPlace = useUsagePlace();
	const open = activateLink(() => navigate({ href: props.href, state: { ryotPlace } }));
	return <a {...props} onClick={open} />;
}
