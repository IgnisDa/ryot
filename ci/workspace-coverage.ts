import assert from "node:assert/strict";

import rootTsconfig from "../tsconfig.json" with { type: "json" };
import { root, workspaces } from "./packages/workspaces";

const configs = await Promise.all(
	workspaces.map(({ directory }) => Bun.file(root + directory + "/tsconfig.json").exists()),
);
const workspaceProjects = workspaces.filter((_, index) => configs[index]);
assert.deepEqual(
	rootTsconfig.references.map(({ path }) => path).sort(),
	workspaceProjects.map(({ directory }) => directory),
	"The root TypeScript solution must reference every workspace project exactly once.",
);

const ownership = await Bun.file(`${root}AGENTS.md`).text();
const unowned = workspaces
	.map(({ directory }) => directory)
	.filter(
		(directory) =>
			!ownership.includes("`" + directory + "`") &&
			!ownership.includes("`" + directory.slice(0, directory.lastIndexOf("/")) + "/*`"),
	);
assert.deepEqual(unowned, [], "The root AGENTS.md ownership map must name every workspace.");
assert.deepEqual(
	workspaceProjects
		.filter(({ manifest: { scripts } }) => !scripts?.check || !scripts.fix)
		.map(({ directory }) => directory),
	[],
	"Every workspace project needs check and fix scripts.",
);
