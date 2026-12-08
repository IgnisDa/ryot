const { execFileSync } = require("node:child_process");

const fragmentPath = /^\.changes\/(?!README\.md$)[^/]+\.md$/;
const shippedPaths =
	/^(kernel|plugins|packages)\/|^apps\/(server|browser-extension|kodi)\/|^ci\/helm\/|^Dockerfile$/;
const unshippedPaths =
	/^plugins\/fixture\/|^packages\/testing\/|(^|\/)(fixtures|test-fixtures)\/|\.test(-support)?\.tsx?$|\.md$/;

function releaseNoteProblem(changes) {
	if (changes.some(({ status, path }) => status !== "D" && fragmentPath.test(path))) {
		return undefined;
	}
	const shipped = changes
		.map(({ path }) => path)
		.filter((path) => shippedPaths.test(path) && !unshippedPaths.test(path));
	if (shipped.length === 0) {
		return undefined;
	}
	const listed = shipped.slice(0, 5).join(", ") + (shipped.length > 5 ? ", …" : "");
	return `This pull request changes shipped code (${listed}) without a release-note fragment. Add one to .changes/ as described in .changes/README.md, or add the no-release-note label if users, administrators and developers would not notice the change.`;
}

function parseNameStatus(output) {
	return output
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => {
			const [status, path] = line.split("\t");
			return { status, path };
		});
}

function changedFiles(base) {
	const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
	if (base === undefined) {
		return parseNameStatus(git("diff", "--name-status", "--no-renames", "HEAD^1", "HEAD"));
	}
	const untracked = git("ls-files", "--others", "--exclude-standard")
		.split("\n")
		.filter((path) => path.length > 0)
		.map((path) => ({ path, status: "A" }));
	const mergeBase = git("merge-base", base, "HEAD").trim();
	return [
		...parseNameStatus(git("diff", "--name-status", "--no-renames", mergeBase)),
		...untracked,
	];
}

if (require.main === module) {
	const problem = releaseNoteProblem(changedFiles(process.argv[2]));
	if (problem !== undefined) {
		console.error(problem);
		process.exit(1);
	}
}

module.exports = { parseNameStatus, releaseNoteProblem };
