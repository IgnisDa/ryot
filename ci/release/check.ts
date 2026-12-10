import assert from "node:assert/strict";

import { parseFragments, parseReleases } from "@ryot-io/release-notes/release";
import { Result } from "effect";

import { readTexts, sourceFiles, sourcePaths } from "./repository.js";

const changePaths = sourcePaths(".changes/*");
const fragments = parseFragments(sourceFiles(changePaths, await readTexts(changePaths)));

const releasePaths = sourcePaths("releases/*/*");
const releases = parseReleases(sourceFiles(releasePaths, await readTexts(releasePaths)));

const problems = [
	...(Result.isFailure(fragments) ? fragments.failure.map((problem) => `.changes/${problem}`) : []),
	...(Result.isFailure(releases) ? releases.failure : []),
];

assert.deepEqual(problems, [], "Every release-note fragment and release must be valid.");
