import { parseRelease, renderReleaseNotes, repositoryUrl } from "@ryot-io/release-notes/release";
import { compareStable, formatVersion, parseVersion } from "@ryot-io/release-notes/version";
import { Result } from "effect";

const root = new URL("../../../", import.meta.url).pathname;
const paths = Array.from(new Bun.Glob("releases/*/*").scanSync({ cwd: root })).sort();
const texts = await Promise.all(paths.map((path) => Bun.file(`${root}${path}`).text()));

const releases = [...new Set(paths.map((path) => path.split("/")[1] ?? ""))]
	.map((name) => {
		const version = parseVersion(name);
		const release = parseRelease(
			paths.flatMap((path, index) =>
				path.startsWith(`releases/${name}/`)
					? [{ source: texts[index] ?? "", name: path.slice(path.lastIndexOf("/") + 1) }]
					: [],
			),
		);
		if (version === undefined || Result.isFailure(release)) {
			throw new Error(`releases/${name} is not a valid release; run bun ci/release/check.ts.`);
		}
		return { version, release: release.success };
	})
	.sort((left, right) => compareStable(right.version, left.version));

const lines = releases.map(({ version }) => `${version.major}.${version.minor}`);

const blocks = releases.flatMap(({ version, release }, index) => {
	const line = lines[index] ?? "";
	return [
		...(lines[index - 1] === line ? [] : [`## ${line}`]),
		`### ${formatVersion(version)}`,
		`Released ${release.date} · [GitHub release](${repositoryUrl}/releases/tag/v${formatVersion(version)})`,
		renderReleaseNotes(release, 4),
	].filter((block) => block.length > 0);
});

await Bun.write(
	new URL("../src/content/docs/changelog.md", import.meta.url),
	`${[
		"---",
		"title: Changelog",
		"description: What changed in each Ryot release, newest first.",
		"tableOfContents:",
		"  maxHeadingLevel: 3",
		"---",
		"",
		`Each release since v11 is listed here. Earlier releases are on [GitHub](${repositoryUrl}/releases).`,
		...blocks.map((block) => `\n${block}`),
	].join("\n")}\n`,
);
