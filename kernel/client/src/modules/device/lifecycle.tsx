import { useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PluginNavigationTarget } from "@ryot-io/plugin-client-contract";
import { Button } from "@ryot-io/plugin-ui-sdk";
import type { PluginClientCatalogEntry } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import type { ManagedRuntime } from "effect";
import { useEffect, useEffectEvent, useLayoutEffect, useSyncExternalStore } from "react";

import { type ApiScope, apiScopeKey } from "#/api/scope";
import { pluginCapabilityAvailable } from "#/modules/device/availability";
import { type DeviceNavigation, DeviceService } from "#/modules/device/service";

type DeviceRuntime = ManagedRuntime.ManagedRuntime<DeviceService, never>;

export function DeviceLifecycle(props: { readonly runtime: DeviceRuntime }) {
	const t = useT();
	const audible = t(kernelMessage("client.device.alert-channel.audible"));
	const silent = t(kernelMessage("client.device.alert-channel.silent"));
	useEffect(() => {
		const service = props.runtime.runSync(DeviceService);
		props.runtime.runFork(service.start);
		return () => {
			props.runtime.runFork(service.stop);
		};
	}, [props.runtime]);
	useEffect(() => {
		props.runtime.runFork(
			props.runtime.runSync(DeviceService).nameAlertChannels({ silent, audible }),
		);
	}, [audible, props.runtime, silent]);
	return null;
}

export function ReturnShortcutBar(props: {
	readonly scope: ApiScope;
	readonly runtime: DeviceRuntime;
	readonly safeAreaBottom: number;
	readonly onNavigate: (target: PluginNavigationTarget) => void;
	readonly isCurrent: (target: PluginNavigationTarget) => boolean;
}) {
	const t = useT();
	const service = props.runtime.runSync(DeviceService);
	const shortcuts = useSyncExternalStore(service.subscribe, service.shortcuts, service.shortcuts);
	const scoped = shortcuts.filter(
		(shortcut) => shortcut.scope === apiScopeKey(props.scope) && !props.isCurrent(shortcut.target),
	);
	return scoped.length === 0 ? null : (
		<aside
			style={{ paddingBottom: Math.max(8, props.safeAreaBottom) }}
			aria-label={t(kernelMessage("client.device.return-shortcuts"))}
			className="flex shrink-0 flex-wrap justify-center gap-2 border-t border-border bg-bg px-4 py-2"
		>
			{scoped.map((shortcut) => (
				<Button
					type="button"
					variant="secondary"
					key={shortcut.installationId}
					onClick={() => props.onNavigate(shortcut.target)}
				>
					{t(shortcut.label)}
				</Button>
			))}
		</aside>
	);
}

export function DeviceScope(props: {
	readonly scope: ApiScope;
	readonly runtime: DeviceRuntime;
	readonly navigation: DeviceNavigation;
	readonly catalog: readonly Pick<PluginClientCatalogEntry, "capabilities" | "installationId">[];
}) {
	const open = useEffectEvent(props.navigation.open);
	const hrefOf = useEffectEvent(props.navigation.hrefOf);
	const { userId, serverUrl } = props.scope;
	useLayoutEffect(() => {
		const service = props.runtime.runSync(DeviceService);
		const reconcile = () => {
			props.runtime.runFork(
				service.setScope(
					{ userId, serverUrl },
					{ open: (target) => open(target), hrefOf: (target) => hrefOf(target) },
					(id, capability) =>
						pluginCapabilityAvailable(capability) &&
						props.catalog.some(
							(entry) => entry.installationId === id && entry.capabilities?.includes(capability),
						),
				),
			);
		};
		reconcile();
		return service.subscribePermissions(reconcile);
	}, [props.runtime, props.catalog, serverUrl, userId]);
	useLayoutEffect(() => {
		const service = props.runtime.runSync(DeviceService);
		return () => {
			props.runtime.runFork(service.setScope(undefined));
		};
	}, [props.runtime]);
	return null;
}
