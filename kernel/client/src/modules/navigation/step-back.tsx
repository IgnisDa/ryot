import { useBlocker, useRouteContext, useRouter } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";

const BELOW_FIRST_PAGE = -1;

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

/**
 * Lets the browser's Back close whatever is on top before it leaves the page.
 *
 * A browser reports Back only between steps of the same document, so the first page of a visit gets
 * a step below it once something opens there. Reaching that step carries on out of the app.
 */
export function BackClosesOverlays() {
	const { history } = useRouter();
	const { backInterceptors } = useRouteContext({ from: "__root__" });
	useEffect(() => {
		let hasStepBelow = false;
		const rewrite = (method: "pushState" | "replaceState", index: number) => {
			const state = { ...history.location.state, __TSR_index: index };
			History.prototype[method].call(window.history, state, "");
		};
		const stopOpened = backInterceptors.subscribe(() => {
			if (hasStepBelow || history.canGoBack()) {
				return;
			}
			hasStepBelow = true;
			rewrite("replaceState", BELOW_FIRST_PAGE);
			rewrite("pushState", 0);
		});
		const stopMoved = history.subscribe(({ location }) => {
			const { __TSR_index: index } = location.state;
			if (index === BELOW_FIRST_PAGE) {
				hasStepBelow = false;
				window.history.replaceState({ ...location.state, __TSR_index: 0 }, "");
				window.history.back();
			}
		});
		return () => {
			stopOpened();
			stopMoved();
		};
	}, [backInterceptors, history]);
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
