import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import type { ManagedRuntime } from "effect";
import { useLayoutEffect } from "react";

import type { ApiScope } from "#/api/scope";
import { pluginCapabilityAvailable } from "#/modules/device/availability";
import { IosLiveActivitiesService } from "#/modules/ios-live-activities/service";

export function IosLiveActivityScope(props: {
	readonly scope: ApiScope;
	readonly catalog: PluginClientCatalog;
	readonly runtime: ManagedRuntime.ManagedRuntime<IosLiveActivitiesService, never>;
}) {
	const { userId, serverUrl } = props.scope;
	useLayoutEffect(() => {
		props.runtime.runFork(
			props.runtime
				.runSync(IosLiveActivitiesService)
				.setScope(
					{ userId, serverUrl },
					pluginCapabilityAvailable("live-activities")
						? props.catalog.filter((entry) => entry.capabilities?.includes("live-activities"))
						: [],
				),
		);
	}, [props.runtime, props.catalog, serverUrl, userId]);
	useLayoutEffect(
		() => () => {
			props.runtime.runFork(
				props.runtime.runSync(IosLiveActivitiesService).clearScope({ userId, serverUrl }),
			);
		},
		[props.runtime, serverUrl, userId],
	);
	return null;
}
