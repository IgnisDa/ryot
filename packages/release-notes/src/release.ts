import type { PublishedRelease } from "@ryot-io/contract/modules/release-notes/schemas";
import {
	formatVersion,
	parseVersion,
	type Version,
} from "@ryot-io/contract/modules/system/version";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Result, Schema } from "effect";

import { type Fragment, parseFragment, readFrontMatter, releaseTextProblem } from "./fragment";
import { type ReleaseSection, releaseSections } from "./sections";
import { compareStable } from "./version";

export const releaseIntroName = "_release.md";

export const repositoryUrl = "https://github.com/IgnisDa/ryot";

export type NamedFragment = Fragment & { readonly name: string };

export type SourceFile = { readonly name: string; readonly source: string };

type Release = ReleaseNotes & { readonly date: string };

type ReleaseNotes = { readonly intro: string; readonly fragments: ReadonlyArray<NamedFragment> };

const decodeReleaseFrontMatter = Schema.decodeUnknownResult(
	Schema.Struct({ date: Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/)) }),
	{ onExcessProperty: "error" },
);

export const parseFragments = (
	files: ReadonlyArray<SourceFile>,
): Result.Result<ReadonlyArray<NamedFragment>, ReadonlyArray<string>> => {
	const problems: Array<string> = [];
	const fragments: Array<NamedFragment> = [];
	for (const { name, source } of files) {
		if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name)) {
			problems.push(`${name}: name fragments <kebab-case-change>.md`);
			continue;
		}
		const parsed = parseFragment(source);
		if (Result.isFailure(parsed)) {
			problems.push(`${name}: ${parsed.failure}`);
		} else {
			fragments.push({ ...parsed.success, name });
		}
	}
	return problems.length > 0
		? Result.fail(problems)
		: Result.succeed(fragments.sort((left, right) => compareCodeUnits(left.name, right.name)));
};

export const parseRelease = (
	files: ReadonlyArray<SourceFile>,
): Result.Result<Release, ReadonlyArray<string>> => {
	const introFile = files.find(({ name }) => name === releaseIntroName);
	const fragments = parseFragments(files.filter((file) => file !== introFile));
	const intro =
		introFile === undefined
			? Result.fail(`${releaseIntroName}: every release has one`)
			: readFrontMatter(introFile.source).pipe(
					Result.flatMap(({ data, body }) => {
						const problem = releaseTextProblem(body);
						return problem === undefined
							? decodeReleaseFrontMatter(data).pipe(
									Result.mapBoth({
										onFailure: (error) => error.message,
										onSuccess: ({ date }) => ({ date, intro: body }),
									}),
								)
							: Result.fail(problem);
					}),
					Result.mapError((problem) => `${releaseIntroName}: ${problem}`),
				);
	const problems = [
		...(Result.isFailure(intro) ? [intro.failure] : []),
		...(Result.isFailure(fragments) ? fragments.failure : []),
	];
	if (Result.isFailure(intro) || Result.isFailure(fragments)) {
		return Result.fail(problems);
	}
	return Result.succeed({ ...intro.success, fragments: fragments.success });
};

const sectionTitles: Record<ReleaseSection, string> = {
	fix: "Fixed",
	feature: "New",
	security: "Security",
	deprecation: "Deprecations",
	breaking: "Breaking changes",
	developers: "For developers",
	"after-upgrade": "After upgrading",
	"before-upgrade": "Before you upgrade",
};

const handles = (credits: ReadonlyArray<string>) => {
	const named = credits.map((name) => `@${name}`);
	const last = named.pop();
	return named.length === 0 ? `${last}` : `${named.join(", ")} and ${last}`;
};

const renderEntryText = ({ body, credits, advisory }: Fragment) => {
	const extras = [
		advisory === undefined
			? []
			: [`See [${advisory}](${repositoryUrl}/security/advisories/${advisory}).`],
		credits === undefined ? [] : [`Thanks to ${handles(credits)}.`],
	].flat();
	return extras.length === 0
		? body
		: `${body}${body.includes("\n") ? "\n\n" : " "}${extras.join(" ")}`;
};

const renderEntry = (fragment: Fragment) =>
	`- ${renderEntryText(fragment).replaceAll(/\n(?=.)/g, "\n  ")}`;

export const inAppRelease = (
	release: Release & { readonly version: Version },
): PublishedRelease => ({
	date: release.date,
	intro: release.intro,
	version: formatVersion(release.version),
	sections: releaseSections(
		release.fragments.filter(
			({ action, audience }) => audience === "users" && action !== "before-upgrade",
		),
	).map(({ section, entries }) => ({ section, entries: entries.map(renderEntryText) })),
});

export const renderReleaseNotes = ({ intro, fragments }: ReleaseNotes, headingLevel = 2) =>
	[
		intro,
		...releaseSections(fragments).map(
			({ section, entries }) =>
				`${"#".repeat(headingLevel)} ${sectionTitles[section]}\n\n${entries.map(renderEntry).join("\n")}`,
		),
	]
		.filter((block) => block.length > 0)
		.join("\n\n");

export const parseReleases = (
	files: ReadonlyArray<{ readonly path: string; readonly source: string }>,
): Result.Result<ReadonlyArray<Release & { readonly version: Version }>, ReadonlyArray<string>> => {
	const names = [...new Set(files.map(({ path }) => path.split("/")[1] ?? ""))];
	const problems: Array<string> = [];
	const releases: Array<Release & { readonly version: Version }> = [];
	for (const name of names) {
		const version = parseVersion(name);
		if (
			version === undefined ||
			version.prerelease !== undefined ||
			formatVersion(version) !== name
		) {
			problems.push(`releases/${name}: name release directories <major>.<minor>.<patch>`);
			continue;
		}
		const release = parseRelease(
			files.flatMap(({ path, source }) =>
				path.startsWith(`releases/${name}/`)
					? [{ source, name: path.slice(path.lastIndexOf("/") + 1) }]
					: [],
			),
		);
		if (Result.isFailure(release)) {
			problems.push(...release.failure.map((problem) => `releases/${name}/${problem}`));
		} else {
			releases.push({ ...release.success, version });
		}
	}
	return problems.length > 0
		? Result.fail(problems)
		: Result.succeed(releases.sort((left, right) => compareStable(right.version, left.version)));
};
