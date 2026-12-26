import type {
	ApplicationDestination,
	ApplicationSelection,
} from "@ryot-io/contract/modules/applications/schemas";
import type { TrackerDefinition } from "@ryot-io/contract/modules/applications/trackers";
import { pluginPath, savedViewPath } from "@ryot-io/contract/modules/plugins/navigation";
import { stampNamespace } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { NavigationData } from "@ryot-io/ryotql-recipes/navigation";

import type { AvailablePlugin } from "#modules/plugins/catalog/runtime-resolver";

export const visibleDestination = (definitions: readonly TrackerDefinition[]) => {
	const keys = new Set(definitions.map((row) => "t:" + row.id));
	return (key: string) => !key.startsWith("t:") || keys.has(key);
};

export const SHARED_PAGES = "s:shared-pages";

export function destinations(
	data: NavigationData & { readonly offered: readonly string[] },
	plugins: readonly AvailablePlugin[],
	selection: ApplicationSelection,
	definitions: readonly TrackerDefinition[] = [],
) {
	const catalog: ApplicationDestination[] = [];
	const defaults: string[] = [];
	const kernelDefaults: string[] = [];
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
			icon: "grid",
			kind: "overview",
			packageId: plugin.packageId,
			href: pluginPath(plugin.packageId),
			installationId: plugin.installationId,
			name: stampNamespace(plugin.id, plugin.manifest.metadata.name),
			plugin: { name: stampNamespace(plugin.id, plugin.manifest.metadata.name) },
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
			key = "k:" + slug;
			href = savedViewPath(reference);
		}
		const tracker =
			reference.kind === "plugin" ? plugin?.manifest.client?.trackers?.[slug] : undefined;
		let actionHref = href;
		if (tracker?.providerSearch) {
			actionHref = href + "?add=true";
		}
		if (tracker?.capturePath && plugin) {
			actionHref = pluginPath(plugin.packageId, tracker.capturePath);
		}
		catalog.push({
			key,
			slug,
			icon,
			href,
			...(tracker?.name
				? {
						tracker: {
							actionHref,
							...(tracker.action ? { action: tracker.action } : {}),
							...(tracker.suggested ? { suggested: true } : {}),
						},
					}
				: {}),
			...(plugin && reference.kind === "plugin"
				? {
						plugin: {
							name: stampNamespace(plugin.id, plugin.manifest.metadata.name),
							...(tracker && !tracker.name ? { secondary: true } : {}),
						},
					}
				: {}),
			kind: "view",
			packageId: view.packageId,
			search: tracker?.search ?? [],
			installationId: view.pluginInstallationId,
			name: tracker?.name && plugin ? stampNamespace(plugin.id, tracker.name) : view.name,
		});
		if (view.isHidden) {
			continue;
		}
		if (reference.kind !== "plugin") {
			kernelDefaults.push(key);
		} else if (tracker?.suggested ?? !Object.keys(plugin?.manifest.client?.trackers ?? {}).length) {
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
			packageId: null,
			kind: "collection",
			installationId: null,
			href: "/e/" + encodeURIComponent(slug),
		});
	}
	for (const tracker of definitions) {
		if (tracker.retired) {
			continue;
		}
		const key = "t:" + tracker.id;
		catalog.push({
			key,
			search: [],
			icon: "list",
			kind: "tracker",
			packageId: null,
			slug: tracker.id,
			name: tracker.name,
			installationId: null,
			href: "/trackers/" + tracker.id,
			tracker: { actionHref: "/trackers/" + tracker.id + "?log=true" },
		});
		defaults.push(key);
	}
	defaults.push(...kernelDefaults);
	catalog.push({
		slug: "",
		search: [],
		icon: "share",
		packageId: null,
		key: SHARED_PAGES,
		installationId: null,
		kind: "shared-pages",
		href: "/shared-pages",
		name: kernelMessage("publishing.pages"),
	});
	if (data.offered.includes(SHARED_PAGES)) {
		defaults.push(SHARED_PAGES);
	}
	return { catalog, defaults, active: selection ?? defaults };
}
