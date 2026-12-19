import { describe, expect, it } from "bun:test";

import {
	isPluginClientArtifactContentType,
	isPluginClientTextSource,
	isPluginSourceFile,
	PLUGIN_CLIENT_ASSET_MIME_TYPES,
	PLUGIN_CLIENT_FILE_EXTENSIONS,
	pluginClientAssetMimeType,
	pluginClientFileExtension,
} from "./source-policy";

describe("plugin client file policy", () => {
	it("defines supported lowercase extensions and asset MIME types", () => {
		expect(PLUGIN_CLIENT_FILE_EXTENSIONS).toEqual([
			".ts",
			".tsx",
			".css",
			".svg",
			".png",
			".jpg",
			".jpeg",
			".gif",
			".webp",
			".avif",
			".ico",
			".mp3",
			".woff2",
			".wasm",
		]);
		expect(PLUGIN_CLIENT_ASSET_MIME_TYPES).toEqual({
			".png": "image/png",
			".gif": "image/gif",
			".jpg": "image/jpeg",
			".mp3": "audio/mpeg",
			".jpeg": "image/jpeg",
			".avif": "image/avif",
			".webp": "image/webp",
			".ico": "image/x-icon",
			".woff2": "font/woff2",
			".svg": "image/svg+xml",
			".wasm": "application/wasm",
		});
	});

	it("classifies text, assets, unsupported files, and uppercase extensions", () => {
		expect(isPluginClientTextSource("client/index.tsx")).toBe(true);
		expect(isPluginClientTextSource("client/logo.svg")).toBe(false);
		expect(pluginClientAssetMimeType("client/font.woff2")).toBe("font/woff2");
		expect(pluginClientAssetMimeType("client/sound.mp3")).toBe("audio/mpeg");
		expect(isPluginClientArtifactContentType("audio/mpeg")).toBe(true);
		expect(isPluginClientArtifactContentType("audio/wav")).toBe(false);
		expect(pluginClientAssetMimeType("client/index.ts")).toBeUndefined();
		expect(pluginClientFileExtension("client/logo.PNG")).toBeUndefined();
		expect(pluginClientFileExtension("client/index.js")).toBeUndefined();
	});

	it("allows only non-test plugin source files under canonical roots", () => {
		expect(
			[
				"backend/index.ts",
				"backend/jobs/import.sandbox.ts",
				"shared/util.ts",
				"client/index.tsx",
				"client/styles.css",
				"client/logo.svg",
				"client/record-editor/sounds/add-entry.mp3",
			].every(isPluginSourceFile),
		).toBe(true);
		expect(
			[
				"backend/data.json",
				"backend/index.tsx",
				"backend/index.test.ts",
				"shared/util.tsx",
				"shared/util.test.ts",
				"client/index.js",
				"client/index.test.tsx",
				"manifest/index.ts",
			].some(isPluginSourceFile),
		).toBe(false);
	});
});
