import { sortBy } from "@ryot-io/ts-utils/lodash";
import { Result, Schema } from "effect";

import {
	type Fragment,
	fragmentAudiences,
	fragmentKinds,
	parseFragment,
	readFrontMatter,
	releaseTextProblem,
} from "./fragment";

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
	return problems.length > 0 ? Result.fail(problems) : Result.succeed(fragments);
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

const sections: ReadonlyArray<readonly [string, (fragment: Fragment) => boolean]> = [
	["Before you upgrade", ({ action }) => action === "before-upgrade"],
	["After upgrading", ({ action }) => action === "after-upgrade"],
	["For developers", ({ audience }) => audience === "developers"],
	["Breaking changes", ({ kind }) => kind === "breaking"],
	["Security", ({ kind }) => kind === "security"],
	["Deprecations", ({ kind }) => kind === "deprecation"],
	["New", ({ kind }) => kind === "feature"],
	["Fixed", ({ kind }) => kind === "fix"],
];

const handles = (credits: ReadonlyArray<string>) => {
	const named = credits.map((name) => `@${name}`);
	const last = named.pop();
	return named.length === 0 ? `${last}` : `${named.join(", ")} and ${last}`;
};

const renderEntry = ({ body, credits, advisory }: NamedFragment) => {
	const extras = [
		advisory === undefined
			? []
			: [`See [${advisory}](${repositoryUrl}/security/advisories/${advisory}).`],
		credits === undefined ? [] : [`Thanks to ${handles(credits)}.`],
	].flat();
	const text =
		extras.length === 0 ? body : `${body}${body.includes("\n") ? "\n\n" : " "}${extras.join(" ")}`;
	return `- ${text.replaceAll(/\n(?=.)/g, "\n  ")}`;
};

export const renderReleaseNotes = ({ intro, fragments }: ReleaseNotes, headingLevel = 2) => {
	const sorted = sortBy(fragments, [
		({ kind }) => fragmentKinds.indexOf(kind),
		({ audience }) => fragmentAudiences.indexOf(audience),
		({ name }) => name,
	]);
	const blocks = sections.flatMap(([title, matches], index) => {
		const entries = sorted.filter(
			(fragment) =>
				matches(fragment) && !sections.slice(0, index).some(([, earlier]) => earlier(fragment)),
		);
		return entries.length === 0
			? []
			: [`${"#".repeat(headingLevel)} ${title}\n\n${entries.map(renderEntry).join("\n")}`];
	});
	return [intro, ...blocks].filter((block) => block.length > 0).join("\n\n");
};
