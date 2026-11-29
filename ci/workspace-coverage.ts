import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

import { workspaces } from "../package.json";
import { references } from "../tsconfig.json";

const root = dirname(import.meta.dirname);
const workspaceProjects = new Set(
	workspaces.flatMap((workspace) =>
		[...new Bun.Glob(`${workspace}/package.json`).scanSync({ cwd: root })]
			.map(dirname)
			.filter((directory) => existsSync(join(root, directory, "tsconfig.json"))),
	),
);
assert.deepEqual(
	references.map(({ path }) => path).sort(),
	[...workspaceProjects].sort(),
	"The root TypeScript solution must reference every workspace project exactly once.",
);
