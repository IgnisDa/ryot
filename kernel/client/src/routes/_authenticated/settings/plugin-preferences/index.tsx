import { clientCapabilityLabels } from "@ryot-io/contract/modules/plugins/activation-review";
import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { Button, RowGroup, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute, Link } from "@tanstack/react-router";
import { Effect } from "effect";
import { useState, useSyncExternalStore } from "react";

import { DeviceService } from "#/modules/device/service";
import { IosLiveActivitiesService } from "#/modules/ios-live-activities/service";
import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { pluginUserSettingsQuery } from "#/modules/settings/plugin-preferences-service";
import { SettingsFrame } from "#/modules/settings/settings-frame";
import { devicePermissionKey, includesInstallation } from "#/persistence/plugin-permissions";
import { ClientStorage } from "#/persistence/storage";

export const Route = createFileRoute("/_authenticated/settings/plugin-preferences/")({
	component: PluginPreferencesRoute,
});

function PluginPreferencesRoute() {
	const t = useT();
	const formatters = useFormatters();
	const settings = useRyotQuery(pluginUserSettingsQuery);
	let content = (
		<StatusMessage tone="pending">
			{t(kernelMessage("client.route.settings.plugin-preferences.loading"))}
		</StatusMessage>
	);
	if (settings.data !== undefined) {
		content =
			settings.data.length === 0 ? (
				<p role="status" className="text-body text-text-muted">
					{t(kernelMessage("client.route.settings.plugin-preferences.none"))}
				</p>
			) : (
				<RowGroup>
					<ul className="divide-y divide-border">
						{settings.data
							.map((setting) => ({ setting, name: t(setting.name) }))
							.sort((left, right) => formatters.compareText(left.name, right.name))
							.map(({ name, setting }) => (
								<li key={setting.id}>
									<Link
										params={{ installationId: setting.id }}
										to="/settings/plugin-preferences/$installationId"
										className="flex min-h-14 items-center gap-3 px-4 text-body text-text hover:bg-hover"
									>
										<AppIcon size="lg" name={setting.icon} className="shrink-0 text-text-muted" />
										<span className="min-w-0 flex-1 wrap-anywhere truncate">{name}</span>
										<AppIcon name="chevron-right" className="text-text-muted" />
									</Link>
								</li>
							))}
					</ul>
				</RowGroup>
			);
	} else if (settings.isError) {
		content = (
			<StatusMessage tone="error">
				{t(kernelMessage("client.route.settings.plugin-preferences.load-failed"))}
			</StatusMessage>
		);
	}

	return (
		<SettingsFrame
			backFallbackHref="/settings"
			title={t(kernelMessage("client.settings.section.plugin-preferences"))}
		>
			<div className="grid gap-6">
				{content}
				<PluginPermissions />
			</div>
		</SettingsFrame>
	);
}
function PluginPermissions() {
	const t = useT();
	const { scope, runtime } = Route.useRouteContext();
	const { catalog } = usePluginCatalog();
	const { permissions } = runtime.runSync(ClientStorage);
	const [error, setError] = useState(false);
	useSyncExternalStore(permissions.subscribe, () => permissions.snapshot(scope));
	const decisions = permissions.read(scope);
	const groups = catalog.flatMap(({ name, capabilities, installationId }) => {
		const data = Object.keys(decisions).some((key) => includesInstallation(key, installationId));
		const rows = (capabilities ?? []).flatMap((capability) => {
			const key = devicePermissionKey(installationId, capability);
			const allowed = permissions.decision(scope, key);
			if (allowed === undefined) {
				return [];
			}
			function toggle() {
				const saved = permissions.decide(scope, key, !allowed);
				setError(!saved);
				if (!saved || !allowed) {
					return;
				}
				const cleanup: Effect.Effect<void, unknown> =
					capability === "live-activities"
						? runtime.runSync(IosLiveActivitiesService).revoke(scope, installationId)
						: runtime.runSync(DeviceService).revoke(scope, installationId, capability);
				runtime.runFork(cleanup.pipe(Effect.catch(() => Effect.sync(() => setError(true)))));
			}
			return [
				<li key={key} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
					<span className="min-w-0 flex-1 wrap-anywhere">
						{t(clientCapabilityLabels[capability])}
					</span>
					<Button size="sm" onClick={toggle} variant="secondary">
						{t(kernelMessage(allowed ? "client.permissions.revoke" : "client.permissions.allow"))}
					</Button>
				</li>,
			];
		});
		if (!data && !rows.length) {
			return [];
		}
		return [
			<section key={installationId} className="grid gap-2 text-body text-text">
				<h3 className="font-medium wrap-anywhere">{t(name)}</h3>
				<RowGroup>
					<ul className="divide-y divide-border">
						{data ? (
							<li className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
								<span>{t(kernelMessage("client.permissions.access"))}</span>
								<Button
									size="sm"
									variant="secondary"
									onClick={() => setError(!permissions.revokeData(scope, installationId))}
								>
									{t(kernelMessage("client.permissions.revoke"))}
								</Button>
							</li>
						) : null}
						{rows}
					</ul>
				</RowGroup>
			</section>,
		];
	});
	return groups.length || error ? (
		<section className="grid gap-4">
			<h2 className="text-heading font-semibold text-text">
				{t(kernelMessage("client.permissions.title"))}
			</h2>
			{error ? (
				<StatusMessage tone="error">{t(kernelMessage("client.permissions.error"))}</StatusMessage>
			) : null}
			{groups}
		</section>
	) : null;
}
