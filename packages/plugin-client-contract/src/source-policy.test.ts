import { describe, expect, it } from "bun:test";

import {
	isPluginClientArtifactContentType,
	isPluginClientTextSource,
	isPluginSourceFile,
	pluginClientAssetMimeType,
	pluginClientFileExtension,
} from "./source-policy";

describe("plugin client file policy", () => {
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
