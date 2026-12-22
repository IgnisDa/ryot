import { defineConfig } from "wxt";

import config from "../wxt.config";

export default defineConfig({
	...config,
	alias: { "~/input": "e2e/input.ts" },
	hooks: {
		// Browser tests cannot answer the browser's permission prompt, so their build needs none.
		"build:manifestGenerated": (_wxt, manifest) => {
			manifest.host_permissions = ["*://*/*"];
			delete manifest.optional_host_permissions;
		},
	},
});
