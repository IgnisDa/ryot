import assert from "node:assert/strict";

import { parseFragment } from "@ryot-io/release-notes/fragment";
import { Result } from "effect";

const directory = new URL("../../.changes", import.meta.url).pathname;
const names = Array.from(new Bun.Glob("*").scanSync({ dot: true, cwd: directory })).filter(
	(name) => name !== "README.md",
);
const sources = await Promise.all(names.map((name) => Bun.file(`${directory}/${name}`).text()));

const problems = names.flatMap((name, index) => {
	if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name)) {
		return [`${name}: name fragments <kebab-case-change>.md`];
	}
	const parsed = parseFragment(sources[index] ?? "");
	return Result.isFailure(parsed) ? [`${name}: ${parsed.failure}`] : [];
});

assert.deepEqual(problems, [], "Every release-note fragment in .changes must be valid.");
