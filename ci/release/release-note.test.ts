import { test } from "bun:test";
import assert from "node:assert/strict";

import { parseNameStatus, releaseNoteProblem } from "./release-note";

const problem = (lines: string[]) => releaseNoteProblem(parseNameStatus(lines.join("\n")));

test("a shipped change needs a fragment", () => {
	assert.match(
		problem([
			"M\tkernel/backend/src/modules/system/routes.ts",
			"A\tinfrastructure/helm/ryot/values.yaml",
		]) ?? "",
		/kernel\/backend\/src\/modules\/system\/routes\.ts, infrastructure\/helm\/ryot\/values\.yaml/,
	);
	assert.match(problem(["M\tDockerfile"]) ?? "", /without a release-note fragment/);
});

test("an added or edited fragment satisfies the check", () => {
	assert.equal(
		problem(["M\tplugins/media/backend/sync.ts", "A\t.changes/plex-sync.md"]),
		undefined,
	);
	assert.equal(
		problem(["M\tplugins/media/backend/sync.ts", "M\t.changes/plex-sync.md"]),
		undefined,
	);
});

test("removing a fragment or editing the guide does not satisfy the check", () => {
	assert.notEqual(
		problem(["M\tkernel/client/src/main.tsx", "D\t.changes/plex-sync.md"]),
		undefined,
	);
	assert.notEqual(problem(["M\tkernel/client/src/main.tsx", "M\t.changes/README.md"]), undefined);
});

test("changes nobody running Ryot would notice need no fragment", () => {
	assert.equal(
		problem([
			"M\tkernel/backend/src/modules/system/routes.test.ts",
			"M\tkernel/client/src/settings.test.tsx",
			"M\tpackages/testing/src/runner.ts",
			"M\tplugins/fixture/manifest/plugin.ts",
			"M\tplugins/media/backend/fixtures/tmdb.json",
			"M\tkernel/backend/README.md",
			"M\tapps/docs/src/content/docs/index.mdx",
			"M\tapps/website/app/root.tsx",
			"M\te2e/tests/login.test.ts",
			"M\t.github/workflows/main.yml",
		]),
		undefined,
	);
});

test("the list of shipped paths is shortened", () => {
	const paths = Array.from({ length: 7 }, (_, index) => `M\tkernel/client/src/page-${index}.tsx`);
	assert.match(problem(paths) ?? "", /page-4\.tsx, …\)/);
});
