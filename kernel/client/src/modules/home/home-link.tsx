import { useNavigate } from "@tanstack/react-router";
import type { ComponentProps } from "react";

import { activateLink } from "#/modules/navigation/link-activation";

export function HomeLink(props: ComponentProps<"a"> & { readonly href: string }) {
	const navigate = useNavigate();
	return <a {...props} onClick={activateLink(() => navigate({ href: props.href }))} />;
}
