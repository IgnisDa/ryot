import assert from "node:assert/strict";

import { parseFragments, parseReleases } from "@ryot-io/release-notes/release";
import { Result } from "effect";

import { introductionProblem, readTexts, sourceFiles, sourcePaths } from "./repository.js";

const changePaths = sourcePaths(".changes/*");
const fragments = parseFragments(sourceFiles(changePaths, await readTexts(changePaths)));

const draftPaths = sourcePaths(".changes/introductions/*");
const drafts = sourceFiles(draftPaths, await readTexts(draftPaths));

const releasePaths = sourcePaths("releases/*/*");
const releases = parseReleases(sourceFiles(releasePaths, await readTexts(releasePaths)));

const problems = [
	...(Result.isFailure(fragments) ? fragments.failure.map((problem) => `.changes/${problem}`) : []),
	...drafts.flatMap(({ path, source }) => {
		const problem = introductionProblem(path, source);
		return problem === undefined ? [] : [`${path}: ${problem}`];
	}),
	...(Result.isFailure(releases) ? releases.failure : []),
];

assert.deepEqual(problems, [], "Every fragment, introduction and release must be valid.");
