import { useFormatters, useT } from "@ryot-io/i18n/react";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { useRyotQuery } from "@ryot-io/plugin-client-sdk/react";
import { RowGroup, StatusMessage } from "@ryot-io/plugin-ui-sdk";
import { AppIcon } from "@ryot-io/plugin-ui-sdk/icon";
import { createFileRoute, Link } from "@tanstack/react-router";

import { usePluginCatalog } from "#/modules/plugins/catalog/provider";
import { pluginUserSettingsQuery } from "#/modules/settings/plugin-preferences-service";
import { SettingsFrame } from "#/modules/settings/settings-frame";

export const Route = createFileRoute("/_authenticated/settings/plugin-preferences/")({
	component: PluginPreferencesRoute,
});

function PluginPreferencesRoute() {
	const t = useT();
	const formatters = useFormatters();
	const { catalog } = usePluginCatalog();
	const settings = useRyotQuery(pluginUserSettingsQuery);
	let content = (
		<StatusMessage tone="pending">
			{t(kernelMessage("client.route.settings.plugin-preferences.loading"))}
		</StatusMessage>
	);
	if (settings.data !== undefined) {
		const plugins = new Map(
			[
				...settings.data,
				...catalog.map(({ name, icon, installationId }) => ({ name, icon, id: installationId })),
			].map(({ id, name, icon }) => [id, { id, icon, name: t(name) }]),
		);
		content =
			plugins.size === 0 ? (
				<p role="status" className="text-body text-text-muted">
					{t(kernelMessage("client.route.settings.plugin-preferences.none"))}
				</p>
			) : (
				<RowGroup>
					<ul className="divide-y divide-border">
						{[...plugins.values()]
							.sort((left, right) => formatters.compareText(left.name, right.name))
							.map(({ id, icon, name }) => (
								<li key={id}>
									<Link
										params={{ installationId: id }}
										to="/settings/plugin-preferences/$installationId"
										className="flex min-h-14 items-center gap-3 px-4 text-body text-text hover:bg-hover"
									>
										<AppIcon size="lg" name={icon} className="shrink-0 text-text-muted" />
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
			{content}
		</SettingsFrame>
	);
}
