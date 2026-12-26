import { formatVersion, parseVersion } from "@ryot-io/contract/modules/system/version";
import { releaseChannel } from "@ryot-io/release-notes/version";

import { git } from "../release/repository";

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
	const version = parseVersion(described);
	if (version === undefined) {
		throw new Error(`Cannot derive a develop version from ${described}.`);
	}
	return { tag: "develop", version: formatVersion(version) };
};

const [channel, tag] = Bun.argv.slice(2);
if (channel !== "develop" && (channel !== "release" || tag === undefined)) {
	throw new Error("Usage: bun tooling/repository/publishing/version.ts develop | release <tag>");
}
const resolved = channel === "develop" ? develop() : release(tag ?? "");
console.log(`version=${resolved.version}\ntag=${resolved.tag}`);
