import assert from "node:assert/strict";

import fallowConfig from "../.fallowrc.json" with { type: "json" };

const root = new URL("..", import.meta.url).pathname;
const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

const plugins = [...new Bun.Glob("plugins/*/manifest/plugin.ts").scanSync({ cwd: root })].map(
	(path) => path.slice(0, path.indexOf("/manifest/")),
);
const modules: Array<unknown> = await Promise.all(
	plugins.map((plugin) => import(`${root}${plugin}/manifest/plugin.ts`)),
);
const declared = plugins.flatMap((plugin, index) => {
	const module = modules[index];
	const client = isRecord(module) && isRecord(module.default) ? module.default.client : undefined;
	const exports = isRecord(client) && isRecord(client.exports) ? client.exports : {};
	return Object.values(exports).flatMap((declaration) =>
		isRecord(declaration) && typeof declaration.entry === "string"
			? [`${plugin}/${declaration.entry}`]
			: [],
	);
});
const configured = fallowConfig.entry
	.filter((pattern) => /^plugins\/[^/]+\/client\//.test(pattern))
	.flatMap((pattern) => Array.from(new Bun.Glob(pattern).scanSync({ cwd: root })));

assert.deepEqual(
	[...new Set(configured)].sort(),
	[...new Set(declared)].sort(),
	"The plugin client entries in .fallowrc.json must match the client exports the plugin manifests declare.",
);
