import type { AppProfile } from "@ryot-io/contract/modules/applications/profiles";

import { launchHref } from "#/modules/applications/profiles";

/** The default app stands for the whole product on a Home Screen, so it carries the product's name. */
const homeScreenName = (app: AppProfile) => (app.isDefault ? "Ryot" : app.name);

export const appManifest = (origin: string, active: AppProfile, apps: readonly AppProfile[]) => ({
	display: "standalone",
	name: homeScreenName(active),
	scope: new URL("/", origin).href,
	short_name: homeScreenName(active),
	start_url: new URL(launchHref(active), origin).href,
	shortcuts: apps.map((app) => ({ name: app.name, url: new URL(launchHref(app), origin).href })),
	icons: [
		{ size: 192, purpose: "any" },
		{ size: 512, purpose: "any" },
		{ size: 512, purpose: "maskable" },
	].map(({ size, purpose }) => ({
		purpose,
		type: "image/png",
		sizes: `${size}x${size}`,
		src: new URL(`/icon-${size}.png`, origin).href,
	})),
});

export function installAppManifest(head: HTMLElement, manifest: ReturnType<typeof appManifest>) {
	const link = head.ownerDocument.createElement("link");
	link.rel = "manifest";
	link.href = `data:application/manifest+json,${encodeURIComponent(JSON.stringify(manifest))}`;
	head.append(link);
	return () => link.remove();
}
