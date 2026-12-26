import { compareCodeUnits } from "@ryot-io/ts-utils/order";

import { pluginPackageKey, type PluginPackageReference } from "./references";

export const findDependencyCycle = (
	root: PluginPackageReference,
	dependencies: (key: string) => null | Readonly<Record<string, PluginPackageReference>>,
) => {
	const settled = new Set<string>();
	const path: PluginPackageReference[] = [];
	const visit = (
		reference: PluginPackageReference,
	): null | ReadonlyArray<PluginPackageReference> => {
		const key = pluginPackageKey(reference);
		const start = path.findIndex((entry) => pluginPackageKey(entry) === key);
		if (start !== -1) {
			return [...path.slice(start), reference];
		}
		const declared = settled.has(key) ? null : dependencies(key);
		if (declared) {
			path.push(reference);
			const ordered = Object.values(declared).sort((left, right) =>
				compareCodeUnits(pluginPackageKey(left), pluginPackageKey(right)),
			);
			for (const dependency of ordered) {
				const cycle = visit(dependency);
				if (cycle) {
					return cycle;
				}
			}
			path.pop();
		}
		settled.add(key);
		return null;
	};
	return visit(root);
};
