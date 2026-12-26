import type { RyotClient } from "@ryot-io/plugin-client-sdk";
import { Effect } from "effect";
import { type RefObject, useEffect, useEffectEvent, useRef } from "react";

import { subscribeNativeResume } from "#/modules/entity-watches/transport";
import type { PluginBridgeSession } from "#/modules/pages/bridge/session";

/**
 * Has the page read again once it is back in view, or something was written. A page that is not
 * active reads once it is.
 */
export function usePageRefresh(input: {
	readonly active: boolean;
	readonly mutationCompleted: RyotClient["mutationCompleted"];
	readonly bridge: RefObject<undefined | PluginBridgeSession>;
	readonly subscribeResume: undefined | ((resumed: () => void) => () => void);
}) {
	const { active, bridge, subscribeResume, mutationCompleted } = input;
	const mutationRevision = useRef(0);
	const refreshedMutationRevision = useRef(0);
	const refresh = useEffectEvent(() => {
		if (active) {
			bridge.current?.sendPageRefresh();
		}
	});
	const hint = useEffectEvent(() => {
		mutationRevision.current++;
		if (active) {
			refreshedMutationRevision.current = mutationRevision.current;
			bridge.current?.sendPageRefresh();
		}
	});

	useEffect(() => {
		const onVisibilityChange = () => {
			if (document.visibilityState === "visible") {
				refresh();
			}
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		const releaseResume = (subscribeResume ?? subscribeNativeResume)(() => refresh());
		return () => {
			document.removeEventListener("visibilitychange", onVisibilityChange);
			releaseResume();
		};
	}, [subscribeResume]);
	useEffect(
		() =>
			mutationCompleted.subscribe({ hint: () => hint(), refresh: () => Effect.sync(() => hint()) }),
		[mutationCompleted],
	);
	useEffect(() => {
		if (active && refreshedMutationRevision.current !== mutationRevision.current) {
			refreshedMutationRevision.current = mutationRevision.current;
			bridge.current?.sendPageRefresh();
		}
	}, [active, bridge]);
}
