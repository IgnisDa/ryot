import { pluginPath, savedViewPath } from "@ryot-io/contract/modules/plugins/navigation";
import type { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import type { PluginDraftIdentity } from "@ryot-io/contract/modules/plugins/workspaces";
import type { PluginPackageId } from "@ryot-io/contract/schema/brands";
import {
	kernelPagePaths,
	type PluginBridgeNavigate,
	type PluginNavigationTarget,
	type PluginRouteLocation,
} from "@ryot-io/plugin-client-contract";
import type { PluginClientCatalog } from "@ryot-io/ryotql-recipes/plugin-client-catalog";
import { Match } from "effect";

type PluginNavigationRequest = { readonly href: string; readonly replace: boolean };

type PluginDraft = { readonly packageId: PluginPackageId; readonly identity: PluginDraftIdentity };

const draftPreviewKeys = new Set(["path", "revisionId", "draftRevision"]);
const dotSegment = /^(?:\.|%2e)(?:\.|%2e)?$/i;
const safeSearch = /^[\w\-.~!$&'()*+,;=:@%/?]*$/;
const safePath = /^\/[\w\-.~!$&'()*+,;=:@%/]*$/;

const dropTrailingSlash = (path: string) =>
	path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;

const catalogPackageId = (catalog: PluginClientCatalog, pluginId: string) =>
	catalog.find((entry) => entry.pluginId === pluginId)?.packageId;

export const effectiveCatalogPlugin = (catalog: PluginClientCatalog, packageId: PluginPackageId) =>
	catalog.find((entry) => entry.packageId === packageId && entry.health !== "incompatible");

export const savedViewHref = (
	reference: SavedViewReference,
	packageId: null | undefined | PluginPackageId,
) => {
	if (reference.kind !== "plugin") {
		return savedViewPath(reference);
	}
	return packageId ? savedViewPath({ packageId, kind: "plugin", slug: reference.slug }) : undefined;
};

/** The previewed draft's location at `path`, without the preview route's own search keys. */
export function pluginDraftLocation(path: string, searchStr: string): PluginRouteLocation {
	const search = new URLSearchParams(searchStr.startsWith("?") ? searchStr.slice(1) : searchStr);
	for (const key of draftPreviewKeys) {
		search.delete(key);
	}
	return { path, kind: "route", search: search.toString() };
}

export function toPluginLocation(
	packageId: PluginPackageId,
	pathname: string,
	searchStr: string,
): PluginRouteLocation {
	const remainder = pathname.slice(pluginPath(packageId).length);
	const path = remainder.startsWith("/") ? dropTrailingSlash(remainder) : "/";
	return {
		path,
		kind: "route",
		search: searchStr.startsWith("?") ? searchStr.slice(1) : searchStr,
	};
}

export function validatePluginLocation(location: PluginRouteLocation) {
	const path = dropTrailingSlash(location.path);
	if (path.startsWith("//") || !safePath.test(path) || !safeSearch.test(location.search)) {
		return undefined;
	}
	if (path.split("/").some((segment) => dotSegment.test(segment))) {
		return undefined;
	}
	return { path, kind: "route", search: location.search } satisfies PluginRouteLocation;
}

/** The preview route's address of `location` in a plugin draft, after the preview's own keys. */
export function pluginDraftPreviewHref(
	draft: PluginDraftIdentity,
	location: Pick<PluginRouteLocation, "path" | "search">,
) {
	const search = new URLSearchParams({
		path: location.path,
		revisionId: draft.revisionId,
		draftRevision: String(draft.draftRevision),
	});
	for (const [key, value] of new URLSearchParams(location.search)) {
		if (!draftPreviewKeys.has(key)) {
			search.append(key, value);
		}
	}
	return `/plugin-preview/${encodeURIComponent(draft.pluginId)}?${search.toString()}`;
}

export function toGlobalHref(target: PluginNavigationTarget, catalog: PluginClientCatalog) {
	return Match.value(target).pipe(
		Match.when({ kind: "plugin-preferences" }, ({ packageId }) => {
			const installation = catalog.find((entry) => entry.packageId === packageId);
			return installation === undefined
				? undefined
				: `/settings/plugin-preferences/${encodeURIComponent(installation.installationId)}`;
		}),
		Match.when({ kind: "plugin-route" }, (location) => {
			const search = location.search === "" ? "" : `?${location.search}`;
			return `${pluginPath(location.packageId, location.path)}${search}`;
		}),
		Match.when({ kind: "entity" }, ({ entityId }) => `/e/${encodeURIComponent(entityId)}`),
		Match.when({ kind: "saved-view" }, ({ reference }) =>
			savedViewHref(
				reference,
				reference.kind === "plugin" ? catalogPackageId(catalog, reference.pluginId) : null,
			),
		),
		Match.when({ kind: "kernel-page" }, ({ page }) => kernelPagePaths[page]),
		Match.exhaustive,
	);
}

/** Routes of a previewed `draft`'s own package stay in its preview. */
export function toNavigationRequest(
	request: PluginBridgeNavigate,
	catalog: PluginClientCatalog,
	draft?: PluginDraft,
): undefined | PluginNavigationRequest {
	const target = Match.value(request.target).pipe(
		Match.when({ kind: "plugin-preferences" }, (preferences) => preferences),
		Match.when({ kind: "plugin-route" }, (route) => {
			const location = validatePluginLocation({
				kind: "route",
				path: route.path,
				search: route.search,
			});
			return location === undefined ? undefined : { ...route, path: location.path };
		}),
		Match.when({ kind: "entity" }, (entity) => (entity.entityId === "" ? undefined : entity)),
		Match.when({ kind: "saved-view" }, (view) => {
			const reference = view.reference;
			return Match.value(reference).pipe(
				Match.when({ kind: "custom" }, ({ savedViewId }) =>
					savedViewId.length === 0 ? undefined : view,
				),
				Match.when({ kind: "plugin" }, ({ slug, pluginId }) =>
					pluginId.length === 0 || slug.length === 0 ? undefined : view,
				),
				Match.when({ kind: "kernel" }, ({ slug }) => (slug.length === 0 ? undefined : view)),
				Match.exhaustive,
			);
		}),
		Match.when({ kind: "kernel-page" }, (page) => page),
		Match.exhaustive,
	);
	if (target === undefined) {
		return undefined;
	}
	const href =
		draft !== undefined && target.kind === "plugin-route" && target.packageId === draft.packageId
			? pluginDraftPreviewHref(draft.identity, target)
			: toGlobalHref(target, catalog);
	return href === undefined ? undefined : { href, replace: request.mode === "replace" };
}
