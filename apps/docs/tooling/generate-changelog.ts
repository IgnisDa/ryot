import { formatVersion } from "@ryot-io/contract/modules/system/version";
import { parseReleases, renderReleaseNotes, repositoryUrl } from "@ryot-io/release-notes/release";
import { Result } from "effect";

const root = new URL("../../../", import.meta.url).pathname;
const paths = Array.from(new Bun.Glob("releases/*/*").scanSync({ cwd: root }));
const texts = await Promise.all(paths.map((path) => Bun.file(`${root}${path}`).text()));
const parsed = parseReleases(paths.map((path, index) => ({ path, source: texts[index] ?? "" })));
if (Result.isFailure(parsed)) {
	throw new Error(parsed.failure.join("\n"));
}
const releases = parsed.success;

const lines = releases.map(({ version }) => `${version.major}.${version.minor}`);

const blocks = releases.flatMap((release, index) => {
	const { version } = release;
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
