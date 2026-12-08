import { formatVersion, parseVersion, releaseChannel } from "@ryot-io/release-notes/version";

import { git } from "../release/repository.js";

const release = (tag: string) => {
	const version = parseVersion(tag);
	if (!tag.startsWith("v") || version === undefined) {
		throw new Error(`Release tag ${tag} is not v<major>.<minor>.<patch>[-<prerelease>].`);
	}
	const { npmTag } = releaseChannel(version, git("tag", "--list", "v*").split("\n"));
	return { tag: npmTag, version: formatVersion(version) };
};

const develop = () => {
	const described = git("describe", "--tags", "--long", "--match", "v[0-9]*", "--abbrev=12");
	const [, tag, commits, sha] = /^(.+)-(\d+)-g([0-9a-f]+)$/.exec(described) ?? [];
	const version = parseVersion(tag ?? "");
	if (version === undefined) {
		throw new Error(`Cannot derive a develop version from ${described}.`);
	}
	const patch = version.patch + (version.prerelease === undefined ? 1 : 0);
	return {
		tag: "develop",
		version: `${version.major}.${version.minor}.${patch}-develop.${commits}.g${sha}`,
	};
};

const [channel, tag] = Bun.argv.slice(2);
if (channel !== "develop" && (channel !== "release" || tag === undefined)) {
	throw new Error("Usage: bun ci/packages/version.ts develop | release <tag>");
}
const resolved = channel === "develop" ? develop() : release(tag ?? "");
console.log(`version=${resolved.version}\ntag=${resolved.tag}`);
