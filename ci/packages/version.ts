const semver = /^(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?$/;

const git = (...args: Array<string>) => {
	const result = Bun.spawnSync(["git", ...args], { stderr: "inherit" });
	if (!result.success) {
		throw new Error(`git ${args.join(" ")} failed`);
	}
	return result.stdout.toString().trim();
};

const release = (tag: string) => {
	const version = tag.replace(/^v/, "");
	if (!tag.startsWith("v") || !semver.test(version)) {
		throw new Error(`Release tag ${tag} is not v<major>.<minor>.<patch>[-<prerelease>].`);
	}
	return { version, tag: version.includes("-") ? "next" : "latest" };
};

const develop = () => {
	const described = git("describe", "--tags", "--long", "--match", "v[0-9]*", "--abbrev=12");
	const [, tag, commits, sha] = /^(.+)-(\d+)-g([0-9a-f]+)$/.exec(described) ?? [];
	const [, major, minor, patch, prerelease] = semver.exec(tag?.replace(/^v/, "") ?? "") ?? [];
	if (major === undefined || minor === undefined || patch === undefined) {
		throw new Error(`Cannot derive a develop version from ${described}.`);
	}
	const base = `${major}.${minor}.${Number(patch) + (prerelease === undefined ? 1 : 0)}`;
	return { tag: "develop", version: `${base}-develop.${commits}.g${sha}` };
};

const [channel, tag] = Bun.argv.slice(2);
if (channel !== "develop" && (channel !== "release" || tag === undefined)) {
	throw new Error("Usage: bun ci/packages/version.ts develop | release <tag>");
}
const resolved = channel === "develop" ? develop() : release(tag ?? "");
console.log(`version=${resolved.version}\ntag=${resolved.tag}`);
