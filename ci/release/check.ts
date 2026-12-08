import assert from "node:assert/strict";

import { parseFragments, parseRelease } from "@ryot-io/release-notes/release";
import { formatVersion, parseVersion } from "@ryot-io/release-notes/version";
import { Result } from "effect";

import { readTexts, sourceFiles, sourcePaths } from "./repository.js";

const changePaths = sourcePaths(".changes/*");
const fragments = parseFragments(sourceFiles(changePaths, await readTexts(changePaths)));

const releasePaths = sourcePaths("releases/*/*");
const releaseFiles = sourceFiles(releasePaths, await readTexts(releasePaths));
const releaseNames = [...new Set(releasePaths.map((path) => path.split("/")[1] ?? ""))];
const releases = releaseNames.map((name) => {
	const version = parseVersion(name);
	if (
		version === undefined ||
		version.prerelease !== undefined ||
		formatVersion(version) !== name
	) {
		return [`releases/${name}: name release directories <major>.<minor>.<patch>`];
	}
	const release = parseRelease(
		releaseFiles.filter(({ path }) => path.startsWith(`releases/${name}/`)),
	);
	return Result.isFailure(release)
		? release.failure.map((problem) => `releases/${name}/${problem}`)
		: [];
});

const problems = [
	...(Result.isFailure(fragments) ? fragments.failure.map((problem) => `.changes/${problem}`) : []),
	...releases.flat(),
];

assert.deepEqual(problems, [], "Every release-note fragment and release must be valid.");
