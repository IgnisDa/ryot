import type { AppProfile } from "@ryot-io/contract/modules/applications/profiles";

import { launchHref } from "#/modules/applications/profiles";

export const appManifest = (origin: string, active: AppProfile, apps: readonly AppProfile[]) => ({
	name: active.name,
	display: "standalone",
	short_name: active.name,
	scope: new URL("/", origin).href,
	start_url: new URL(launchHref(active), origin).href,
	shortcuts: apps.map((app) => ({ name: app.name, url: new URL(launchHref(app), origin).href })),
	icons: [
		{ sizes: "180x180", type: "image/png", src: new URL("/apple-touch-icon.png", origin).href },
	],
});

export function installAppManifest(head: HTMLElement, manifest: ReturnType<typeof appManifest>) {
	const link = head.ownerDocument.createElement("link");
	link.rel = "manifest";
	link.href = `data:application/manifest+json,${encodeURIComponent(JSON.stringify(manifest))}`;
	head.append(link);
	return () => link.remove();
}
