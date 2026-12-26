import { formatVersion, parseVersion } from "@ryot-io/contract/modules/system/version";
import { parseFragments, releaseIntroName } from "@ryot-io/release-notes/release";
import { bumpVersion, releaseBumpProblem, requiredBump } from "@ryot-io/release-notes/version";
import { Result } from "effect";

import {
	git,
	introductionPath,
	introductionProblem,
	previousTag,
	readTexts,
	root,
	sourceFiles,
	sourcePaths,
} from "./repository.js";

const [requested] = Bun.argv.slice(2);

const changePaths = sourcePaths(".changes/*");
const texts = await readTexts(changePaths);
const fragments = parseFragments(sourceFiles(changePaths, texts));
if (Result.isFailure(fragments)) {
	throw new Error(fragments.failure.join("\n"));
}
if (fragments.success.length === 0 && requested === undefined) {
	throw new Error(
		"There are no fragments in .changes; name the version to release only an introduction.",
	);
}

const previous = parseVersion(previousTag("HEAD", { stable: true }));
if (previous === undefined) {
	throw new Error("The latest release tag is not a version.");
}
const required = requiredBump(fragments.success);
const next = requested === undefined ? bumpVersion(previous, required) : parseVersion(requested);
if (next === undefined || next.prerelease !== undefined) {
	throw new Error(
		"Usage: bun tooling/repository/release/prepare.ts [<major>.<minor>.<patch>]. Pre-releases take their notes from .changes, so tag them directly.",
	);
}
const problem = releaseBumpProblem(previous, next, required);
if (problem !== undefined) {
	throw new Error(problem);
}

const version = formatVersion(next);
const directory = `releases/${version}`;
if (sourcePaths(`${directory}/*`).length > 0) {
	throw new Error(`${directory} already exists.`);
}
const draftPath = introductionPath(version);
const draft = Bun.file(`${root}${draftPath}`);
const consumed = [...changePaths];
let intro = "";
if (await draft.exists()) {
	const text = await draft.text();
	const issue = introductionProblem(draftPath, text);
	if (issue !== undefined) {
		throw new Error(`${draftPath}: ${issue}`);
	}
	intro = `\n${text.trim()}\n`;
	consumed.push(draftPath);
}
await Bun.write(
	`${root}${directory}/${releaseIntroName}`,
	`---\ndate: ${new Date().toISOString().slice(0, 10)}\n---\n${intro}`,
);
await Promise.all(
	changePaths.map((path, index) =>
		Bun.write(`${root}${directory}/${path.slice(".changes/".length)}`, texts[index] ?? ""),
	),
);
await Promise.all(consumed.map((path) => Bun.file(`${root}${path}`).delete()));
if (consumed.length > 0) {
	git("rm", "--cached", "--ignore-unmatch", "--quiet", "--", ...consumed);
}
git("add", "--", directory);

console.log(
	[
		`Prepared ${directory}. Review ${releaseIntroName}, preview the notes with \`bun tooling/repository/release/notes.ts v${version}\`, then commit and open a pull request; merging it tags v${version} and starts the release.`,
		...fragments.success.flatMap(({ advisory }) =>
			advisory === undefined ? [] : [`The release publishes ${advisory} as fixed in ${version}.`],
		),
	].join("\n"),
);
