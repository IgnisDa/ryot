import { type PluginPackageId, pluginPackageSegments } from "../../schema/brands";
import type { SavedViewReference } from "./references";

type SavedViewPathReference =
	| Exclude<SavedViewReference, { readonly kind: "plugin" }>
	| { readonly slug: string; readonly kind: "plugin"; readonly packageId: PluginPackageId };

const dotSegment = /^(?:\.|%2e)(?:\.|%2e)?$/i;
const safePath = /^\/[\w\-.~!$&'()*+,;=:@%/]*$/;

export const isPluginRoutePath = (path: string) =>
	!path.startsWith("//") &&
	safePath.test(path) &&
	!path.split("/").some((segment) => dotSegment.test(segment));

const packagePath = (packageId: PluginPackageId) => {
	const { name, publisher } = pluginPackageSegments(packageId);
	return `${encodeURIComponent(publisher)}/${encodeURIComponent(name)}`;
};

export const pluginPath = (packageId: PluginPackageId, path = "/") => {
	const normalizedPath = path.startsWith("/") ? path : `/${path}`;
	return `/p/${packagePath(packageId)}${path === "/" ? "" : normalizedPath}`;
};

export function savedViewPath(reference: SavedViewPathReference): string {
	switch (reference.kind) {
		case "kernel":
			return `/v/k/${encodeURIComponent(reference.slug)}`;
		case "plugin":
			return `/v/p/${packagePath(reference.packageId)}/${encodeURIComponent(reference.slug)}`;
		default:
			throw new Error(`Unknown saved view reference: ${String(reference satisfies never)}`);
	}
}
