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
	rootTsconfig.references.map(({ path }) => path).sort((left, right) => left.localeCompare(right)),
	workspaceProjects.sort((left, right) => left.localeCompare(right)),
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
