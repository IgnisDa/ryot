import assert from "node:assert/strict";

import rootPackage from "../package.json" with { type: "json" };
import rootTsconfig from "../tsconfig.json" with { type: "json" };

const root = new URL("..", import.meta.url).pathname;
const directories = (pattern: string) =>
	new Set(
		[...new Bun.Glob(pattern).scanSync({ cwd: root })].map((path) =>
			path.slice(0, path.lastIndexOf("/")),
		),
	);
const workspaceProjects = rootPackage.workspaces.flatMap((workspace) => {
	const projects = directories(`${workspace}/tsconfig.json`);
	return [...directories(`${workspace}/package.json`)].filter((directory) =>
		projects.has(directory),
	);
});
assert.deepEqual(
	rootTsconfig.references.map(({ path }) => path).sort(),
	workspaceProjects.sort(),
	"The root TypeScript solution must reference every workspace project exactly once.",
);

const ownership = await Bun.file(`${root}AGENTS.md`).text();
const unowned = rootPackage.workspaces
	.flatMap((workspace) => Array.from(directories(`${workspace}/package.json`)))
	.filter(
		(directory) =>
			!ownership.includes(`\`${directory}\``) &&
			!ownership.includes(`\`${directory.slice(0, directory.lastIndexOf("/"))}/*\``),
	);
assert.deepEqual(unowned, [], "The root AGENTS.md ownership map must name every workspace.");

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;
const manifests = await Promise.all(
	workspaceProjects.map((directory) => Bun.file(`${root}${directory}/package.json`).text()),
);
const untypechecked = workspaceProjects.filter((_, index) => {
	const manifest: unknown = JSON.parse(manifests[index] ?? "{}");
	const scripts = isRecord(manifest) && isRecord(manifest.scripts) ? manifest.scripts : {};
	const script = (name: string) => (typeof scripts[name] === "string" ? scripts[name] : "");
	const check = script("check");
	return ![
		check,
		...Array.from(check.matchAll(/bun run ([\w:-]+)/g), ([, name]) => script(name ?? "")),
	].some((command) => command.includes("bun --check"));
});
assert.deepEqual(
	untypechecked,
	[],
	"Every workspace project's check script must type-check it with `bun --check`.",
);
