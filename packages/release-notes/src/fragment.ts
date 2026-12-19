import {
	fragmentAudiences,
	fragmentKinds,
	upgradeActions,
} from "@ryot-io/contract/modules/release-notes/schemas";
import { Result, Schema } from "effect";
import { parse } from "yaml";

const FragmentFrontMatter = Schema.Struct({
	kind: Schema.Literals(fragmentKinds),
	action: Schema.optionalKey(Schema.Literals(upgradeActions)),
	audience: Schema.optionalKey(Schema.Literals(fragmentAudiences)),
	advisory: Schema.optionalKey(
		Schema.String.check(Schema.isPattern(/^GHSA(?:-[23456789cfghjmpqrvwx]{4}){3}$/)),
	),
	credits: Schema.optionalKey(
		Schema.NonEmptyArray(
			Schema.String.check(Schema.isPattern(/^[A-Za-z0-9](?:-?[A-Za-z0-9]){0,38}$/)),
		),
	),
}).check(
	Schema.makeFilter(
		({ kind, advisory }) =>
			advisory === undefined || kind === "security" || "Only security notes name an advisory",
	),
);

const decodeFrontMatter = Schema.decodeUnknownResult(FragmentFrontMatter, {
	onExcessProperty: "error",
});

export type Fragment = FrontMatter & {
	readonly body: string;
	readonly audience: NonNullable<FrontMatter["audience"]>;
};

type FrontMatter = typeof FragmentFrontMatter.Type;

export const readFrontMatter = (
	source: string,
): Result.Result<{ readonly body: string; readonly data: unknown }, string> => {
	const [, frontMatter, content] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source) ?? [];
	if (frontMatter === undefined || content === undefined) {
		return Result.fail("The file starts with front matter between two `---` lines.");
	}
	try {
		const data: unknown = parse(frontMatter);
		return Result.succeed({ data, body: content.trim() });
	} catch (error) {
		return Result.fail(`Front matter is not valid YAML: ${String(error)}`);
	}
};

const fragmentProseLimit = 500;

const textProblems: ReadonlyArray<readonly [RegExp, string]> = [
	[/^#{1,6}\s/, "Release-note text cannot contain headings; release notes add their own."],
	[
		/\]\((?!https?:\/\/)/,
		"Link with full URLs, such as https://docs.ryot.io/…, because release notes also appear on GitHub.",
	],
	[
		/github\.com\/[^/\s]+\/[^/\s]+\/(?:pull|issues|commit)\//,
		"Leave out links to pull requests, issues and commits; the release links the full diff.",
	],
];

const proseProblems: ReadonlyArray<readonly [RegExp, string]> = [
	[
		/(?:^|[^\w&/])#\d+\b/,
		"Leave out pull request and issue numbers; the release links the full diff.",
	],
	[
		/(?:^|[\s(])@[A-Za-z0-9-]+(?![\w/-])/,
		"Credit people with the `credits` field instead of mentioning them.",
	],
	[
		/\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/,
		"Leave out commit hashes; the release links the full diff.",
	],
];

const unfencedLines = (text: string) => {
	let fenced = false;
	return text.split("\n").filter((line) => {
		if (/^\s*(?:```|~~~)/.test(line)) {
			fenced = !fenced;
			return false;
		}
		return !fenced;
	});
};

const prose = (line: string) =>
	line
		.replaceAll(/`[^`]*`/g, "")
		.replaceAll(/\]\([^)]*\)/g, "]")
		.replaceAll(/https?:\/\/\S+/g, "");

export const releaseTextProblem = (text: string) => {
	for (const line of unfencedLines(text)) {
		const problem =
			textProblems.find(([pattern]) => pattern.test(line)) ??
			proseProblems.find(([pattern]) => pattern.test(prose(line)));
		if (problem !== undefined) {
			return problem[1];
		}
	}
	return undefined;
};

export const parseFragment = (source: string): Result.Result<Fragment, string> => {
	const read = readFrontMatter(source);
	if (Result.isFailure(read)) {
		return Result.fail(read.failure);
	}
	const { data, body } = read.success;
	if (body.length === 0) {
		return Result.fail("A fragment needs text after its front matter.");
	}
	const problem = releaseTextProblem(body);
	if (problem !== undefined) {
		return Result.fail(problem);
	}
	if (unfencedLines(body).map(prose).join(" ").length > fragmentProseLimit) {
		return Result.fail(
			`Keep a fragment to one or two sentences, at most ${fragmentProseLimit} characters besides code and links; link the documentation for the details.`,
		);
	}
	const decoded = decodeFrontMatter(data);
	if (Result.isFailure(decoded)) {
		return Result.fail(decoded.failure.message);
	}
	return Result.succeed({
		...decoded.success,
		body,
		audience: decoded.success.audience ?? "users",
	});
};
