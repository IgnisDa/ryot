import { useBlocker, useRouteContext, useRouter } from "@tanstack/react-router";
import { useCallback } from "react";

/** Lets the browser's Back close whatever is on top before it leaves the page. */
export function BackClosesOverlays() {
	const { backInterceptors } = useRouteContext({ from: "__root__" });
	useBlocker({
		enableBeforeUnload: false,
		shouldBlockFn: useCallback(
			({ action }: { readonly action: string }) =>
				action === "BACK" && backInterceptors.stopsStepBack(),
			[backInterceptors],
		),
	});
	return null;
}

/** Steps back to where the person came from, or runs `otherwise` when this is their first page. */
export function useStepBack() {
	const router = useRouter();
	const { backInterceptors } = useRouteContext({ from: "__root__" });
	return useCallback(
		(otherwise: () => void) => {
			if (router.history.canGoBack()) {
				backInterceptors.leave(() => router.history.back());
			} else {
				otherwise();
			}
		},
		[backInterceptors, router],
	);
}
