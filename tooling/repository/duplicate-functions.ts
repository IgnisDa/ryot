import assert from "node:assert/strict";

import { parseSync } from "oxc-parser";

const MIN_BODY_LENGTH = 100;

const allowed: ReadonlyArray<{ readonly reason: string; readonly files: ReadonlyArray<string> }> = [
	{
		reason: "Authored and bound RyotQL declare one shape over their own expression schemas.",
		files: [
			"packages/contract/src/modules/ryotql/authored.ts",
			"packages/contract/src/modules/ryotql/language.ts",
		],
	},
	{
		reason:
			"Media descriptors instantiate one renderer template over their own queries, bodies and presentations.",
		files: [
			"plugins/media/client/media/creator-schema.tsx",
			"plugins/media/client/media/episodic-schema.tsx",
			"plugins/media/client/media/flat-schema.tsx",
			"plugins/media/client/media/group-schema.tsx",
		],
	},
	{
		reason: "File routes read their own route API; the plugin index and splat render one page.",
		files: [
			"kernel/client/src/routes/_authenticated/p/$publisher/$name/$.tsx",
			"kernel/client/src/routes/_authenticated/p/$publisher/$name/index.tsx",
		],
	},
	{
		reason: "Each plugin template is a standalone source tree that an agent starts a plugin from.",
		files: [
			"packages/plugin-templates/templates/provider/client/entries/home.tsx",
			"packages/plugin-templates/templates/provider/shared/plugin-identity.ts",
			"packages/plugin-templates/templates/screen/shared/plugin-identity.ts",
			"packages/plugin-templates/templates/tracker/client/entries/home.tsx",
			"packages/plugin-templates/templates/tracker/shared/plugin-identity.ts",
		],
	},
	{
		reason: "Both forms render a controlled name field through the shared Field render prop.",
		files: [
			"kernel/client/src/modules/collections/collection-editor.tsx",
			"kernel/client/src/modules/provider-add/inline-create.tsx",
		],
	},
];

const root = new URL("../..", import.meta.url).pathname;
const excluded =
	/(^e2e\/|^apps\/server\/src\/migrations\/|\/drizzle\/|\.generated\.|\.(test|spec)\.tsx?$|\.test-support\.tsx?$|\/(test|tests|testing|test-fixtures)\/)/;
const listed = Bun.spawnSync(
	["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.ts", "*.tsx"],
	{ cwd: root },
);
assert.ok(listed.success, listed.stderr.toString());
const candidates = listed.stdout
	.toString()
	.split("\0")
	.filter((file) => file !== "" && !excluded.test(file));

type Node = { readonly end: number; readonly type?: string; readonly start: number };
const functionTypes = new Set([
	"FunctionExpression",
	"FunctionDeclaration",
	"ArrowFunctionExpression",
]);
const isArray = (value: unknown): value is readonly unknown[] => Array.isArray(value);
const isNode = (value: unknown): value is Node =>
	typeof value === "object" && value !== null && "type" in value && "start" in value;

const clusters = new Map<string, Set<string>>();
const locations = new Map<string, string[]>();
const present = await Promise.all(candidates.map((file) => Bun.file(root + file).exists()));
const files = candidates.filter((_, index) => present[index]);
const sources = await Promise.all(files.map((file) => Bun.file(root + file).text()));
for (const [index, file] of files.entries()) {
	const source = sources[index] ?? "";
	const pending: unknown[] = [parseSync(file, source).program];
	while (pending.length > 0) {
		const value = pending.pop();
		if (isArray(value)) {
			pending.push(...value);
			continue;
		}
		if (typeof value !== "object" || value === null) {
			continue;
		}
		if (isNode(value) && value.type !== undefined && functionTypes.has(value.type)) {
			const body = source
				.slice(value.start, value.end)
				.replace(/^[^(]*/, "")
				.replaceAll(/\s+/g, " ");
			if (body.length >= MIN_BODY_LENGTH) {
				clusters.set(body, (clusters.get(body) ?? new Set()).add(file));
				const line = source.slice(0, value.start).split("\n").length;
				locations.set(body, [...(locations.get(body) ?? []), `${file}:${line}`]);
			}
		}
		for (const child of Object.values(value)) {
			pending.push(child);
		}
	}
}

const violations = [...clusters].filter(
	([, clusterFiles]) =>
		clusterFiles.size > 1 &&
		!allowed.some((entry) => [...clusterFiles].every((file) => entry.files.includes(file))),
);
assert.equal(
	violations.length,
	0,
	[
		"Identical function bodies exist in several files. Move them to one owning module, or add a reasoned entry to tooling/repository/duplicate-functions.ts.",
		...violations.map(
			([body]) => `${(locations.get(body) ?? []).join("\n")}\n  ${body.slice(0, 160)}`,
		),
	].join("\n\n"),
);
