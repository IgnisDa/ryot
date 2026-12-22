import { formatVersion, parseVersion } from "@ryot-io/contract/modules/system/version";
import {
	parseFragments,
	parseRelease,
	renderReleaseNotes,
	repositoryUrl,
} from "@ryot-io/release-notes/release";
import { releaseBumpProblem, requiredBump } from "@ryot-io/release-notes/version";
import { Result } from "effect";

import {
	introductionPath,
	previousTag,
	readTexts,
	sourceFiles,
	sourcePaths,
	tagExists,
} from "./repository.js";

const [tag = ""] = Bun.argv.slice(2);
const version = parseVersion(tag);
if (!tag.startsWith("v") || version === undefined) {
	throw new Error(
		"Usage: bun tooling/repository/release/notes.ts v<major>.<minor>.<patch>[-<prerelease>]",
	);
}

const base = tagExists(tag) ? `${tag}^` : "HEAD";
const changePaths = sourcePaths(".changes/*");
const pending = parseFragments(sourceFiles(changePaths, await readTexts(changePaths)));
if (Result.isFailure(pending)) {
	throw new Error(pending.failure.join("\n"));
}

const released = formatVersion(version);
const releasePaths = sourcePaths(`releases/${released}/*`);
const releaseFiles = sourceFiles(releasePaths, await readTexts(releasePaths));

const notes = () => {
	if (version.prerelease !== undefined) {
		return { intro: "", fragments: pending.success };
	}
	if (pending.success.length > 0 || sourcePaths(introductionPath(released)).length > 0) {
		throw new Error(
			`.changes has unreleased notes for ${tag}. Run bun tooling/repository/release/prepare.ts ${released} first.`,
		);
	}
	if (releaseFiles.length === 0) {
		throw new Error(
			`releases/${released} does not exist; run bun tooling/repository/release/prepare.ts ${released} first.`,
		);
	}
	const release = parseRelease(releaseFiles);
	if (Result.isFailure(release)) {
		throw new Error(release.failure.join("\n"));
	}
	const previous = parseVersion(previousTag(base, { stable: true }));
	const problem =
		previous === undefined
			? "The previous release tag is not a version."
			: releaseBumpProblem(previous, version, requiredBump(release.success.fragments));
	if (problem !== undefined) {
		throw new Error(problem);
	}
	return release.success;
};

const comparison = `**Full diff**: ${repositoryUrl}/compare/${previousTag(base, { stable: version.prerelease === undefined })}...${tag}`;
console.log(
	[renderReleaseNotes(notes()), comparison].filter((block) => block.length > 0).join("\n\n"),
);
