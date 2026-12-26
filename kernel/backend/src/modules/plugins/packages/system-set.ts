import { findDependencyCycle } from "@ryot-io/contract/modules/plugins/dependencies";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import { pluginConfigEnvironmentKey } from "@ryot-io/contract/modules/plugins/plugin-config";
import { definitionOwner, pluginPackageKey } from "@ryot-io/contract/modules/plugins/references";
import type { DefinitionSetPlugin } from "@ryot-io/definitions/definition-set";

import { buildHttpRateLimitLookups } from "../catalog/http-rate-limits";

export const validateSystemPluginDeployment = (plugins: ReadonlyArray<DefinitionSetPlugin>) => {
	const packageIds = new Set<PluginManifest["metadata"]["packageId"]>();
	for (const plugin of plugins) {
		const packageId = plugin.manifest.metadata.packageId;
		if (packageIds.has(packageId)) {
			throw new Error(`Duplicate package identity '${packageId}' in active system plugins`);
		}
		packageIds.add(packageId);
		const cycle = findDependencyCycle({ packageId, scope: "system" }, (key) => {
			const target = plugins.find(
				({ manifest }) =>
					pluginPackageKey({ scope: "system", packageId: manifest.metadata.packageId }) === key,
			);
			return target ? (target.manifest.dependencies ?? {}) : null;
		});
		if (cycle) {
			throw new Error(
				`System plugin dependencies form a cycle: ${cycle.map((reference) => reference.packageId).join(" -> ")}`,
			);
		}
		const environmentKeys = new Set<string>();
		for (const key of Object.keys(plugin.manifest.configSchema.fields)) {
			const environmentKey = pluginConfigEnvironmentKey(packageId, key);
			if (environmentKeys.has(environmentKey)) {
				throw new Error(`Duplicate plugin config environment variable '${environmentKey}'`);
			}
			environmentKeys.add(environmentKey);
		}
	}
	buildHttpRateLimitLookups(
		plugins.map(({ id, manifest }) => ({
			owner: definitionOwner(id),
			packageId: manifest.metadata.packageId,
			httpRateLimits: manifest.httpRateLimits,
		})),
	);
};
