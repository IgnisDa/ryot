import type {
	ApplicationDestination,
	ApplicationSelection,
} from "@ryot-io/contract/modules/applications/schemas";
import { pluginPath, savedViewPath } from "@ryot-io/contract/modules/plugins/navigation";
import { stampNamespace } from "@ryot-io/i18n/message";
import type { NavigationData } from "@ryot-io/ryotql-recipes/navigation";

import type { AvailablePlugin } from "#modules/plugins/catalog/runtime-resolver";

export function destinations(
	data: NavigationData,
	plugins: readonly AvailablePlugin[],
	selection: ApplicationSelection,
) {
	const catalog: ApplicationDestination[] = [];
	const defaults: string[] = [];
	const installed = new Map(plugins.map((plugin) => [plugin.installationId, plugin]));
	for (const plugin of plugins) {
		const client = plugin.manifest.client;
		if (!client?.routes?.["/"]) {
			continue;
		}
		const key = "p:" + plugin.installationId;
		catalog.push({
			key,
			slug: "",
			search: [],
			summary: false,
			kind: "overview",
			icon: "layout-grid",
			packageId: plugin.packageId,
			href: pluginPath(plugin.packageId),
			installationId: plugin.installationId,
			name: stampNamespace(plugin.id, plugin.manifest.metadata.name),
		});
		if (!Object.keys(client.trackers ?? {}).length) {
			defaults.push(key);
		}
	}
	for (const view of data.savedViews) {
		const { slug, icon, reference } = view;
		const plugin = view.pluginInstallationId ? installed.get(view.pluginInstallationId) : undefined;
		let key: string;
		let href: string;
		if (reference.kind === "plugin") {
			if (!plugin || plugin.id !== reference.pluginId) {
				continue;
			}
			key = "v:" + plugin.installationId + ":" + slug;
			href = savedViewPath({ slug, kind: "plugin", packageId: plugin.packageId });
		} else {
			key = reference.kind === "kernel" ? "k:" + slug : "u:" + reference.savedViewId;
			href = savedViewPath(reference);
		}
		const tracker =
			reference.kind === "plugin" ? plugin?.manifest.client?.trackers?.[slug] : undefined;
		catalog.push({
			key,
			slug,
			icon,
			href,
			kind: "view",
			packageId: view.packageId,
			search: tracker?.search ?? [],
			summary: Boolean(tracker?.summary),
			installationId: view.pluginInstallationId,
			name: tracker?.name && plugin ? stampNamespace(plugin.id, tracker.name) : view.name,
		});
		if (!view.isHidden) {
			defaults.push(key);
		}
	}
	for (const { slug, name, icon } of data.collections) {
		const key = "c:" + slug;
		catalog.push({
			key,
			name,
			icon,
			slug,
			search: [],
			summary: false,
			packageId: null,
			kind: "collection",
			installationId: null,
			href: "/e/" + encodeURIComponent(slug),
		});
		defaults.push(key);
	}
	return { catalog, defaults, active: selection ?? defaults };
}
