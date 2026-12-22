import { formatVersion, parseVersion } from "@ryot-io/contract/modules/system/version";
import { releaseTextProblem } from "@ryot-io/release-notes/fragment";
import type { SourceFile } from "@ryot-io/release-notes/release";

export const root = new URL("../../..", import.meta.url).pathname;

export const introductionPath = (version: string) => `.changes/introductions/${version}.md`;

export const introductionProblem = (path: string, source: string) => {
	const version = parseVersion(path.slice(path.lastIndexOf("/") + 1, -".md".length));
	if (
		version === undefined ||
		version.prerelease !== undefined ||
		introductionPath(formatVersion(version)) !== path
	) {
		return "Name introductions <major>.<minor>.<patch>.md.";
	}
	const text = source.trim();
	return text.length === 0 ? "An introduction needs text." : releaseTextProblem(text);
};

export const git = (...args: Array<string>) => {
	const result = Bun.spawnSync(["git", ...args], { cwd: root, stderr: "inherit" });
	if (!result.success) {
		throw new Error(`git ${args.join(" ")} failed`);
	}
	return result.stdout.toString().trim();
};

export const tagExists = (tag: string) =>
	Bun.spawnSync(["git", "rev-parse", "--quiet", "--verify", `refs/tags/${tag}`], { cwd: root })
		.success;

export const previousTag = (ref: string, { stable }: { readonly stable: boolean }) =>
	git(
		"describe",
		"--tags",
		"--abbrev=0",
		"--match",
		"v[0-9]*",
		...(stable ? ["--exclude", "*-*"] : []),
		ref,
	);

export const sourcePaths = (pattern: string) =>
	Array.from(new Bun.Glob(pattern).scanSync({ cwd: root, dot: true }))
		.filter((path) => !path.endsWith("/README.md"))
		.sort();

export const readTexts = (paths: ReadonlyArray<string>) =>
	Promise.all(paths.map((path) => Bun.file(`${root}${path}`).text()));

export const sourceFiles = (
	paths: ReadonlyArray<string>,
	texts: ReadonlyArray<string>,
): Array<SourceFile & { readonly path: string }> =>
	paths.map((path, index) => ({
		path,
		source: texts[index] ?? "",
		name: path.slice(path.lastIndexOf("/") + 1),
	}));
