import { describe, expect, it } from "bun:test";

import type { AppProfile } from "@ryot-io/contract/modules/applications/profiles";

import { appManifest, installAppManifest } from "#/modules/shell/app-manifest";

const app = (id: string, name: string, isDefault = false): AppProfile => ({
	id,
	name,
	isDefault,
	rule: null,
	revision: 1,
	start: "home",
	readOnly: false,
	theme: "inherit",
});

const personal = app("personal", "Personal", true);
const work = app("work club", "Work");

describe("app manifest", () => {
	it("launches the open app from the Home Screen and lists every app as a shortcut", () => {
		const manifest = appManifest("https://ryot.example", work, [personal, work]);

		expect(manifest.name).toBe("Work");
		expect(manifest.start_url).toBe("https://ryot.example/home?app=work%20club");
		expect(manifest.shortcuts).toEqual([
			{ name: "Personal", url: "https://ryot.example/home" },
			{ name: "Work", url: "https://ryot.example/home?app=work%20club" },
		]);
	});

	it("installs the manifest link until cleanup", () => {
		const cleanup = installAppManifest(
			document.head,
			appManifest("https://ryot.example", personal, [personal]),
		);
		const link = document.head.querySelector<HTMLLinkElement>('link[rel="manifest"]');
		const href = link?.getAttribute("href") ?? "";

		expect(href.startsWith("data:application/manifest+json,")).toBe(true);
		expect(decodeURIComponent(href)).toContain('"start_url":"https://ryot.example/home"');
		cleanup();
		expect(document.head.querySelector('link[rel="manifest"]')).toBeNull();
	});
});
