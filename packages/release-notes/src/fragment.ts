import { Result, Schema } from "effect";
import { parse } from "yaml";

export const fragmentKinds = ["breaking", "security", "deprecation", "feature", "fix"] as const;
export const fragmentAudiences = ["users", "admins", "developers"] as const;

const FragmentFrontMatter = Schema.Struct({
	kind: Schema.Literals(fragmentKinds),
	audience: Schema.optionalKey(Schema.Literals(fragmentAudiences)),
	action: Schema.optionalKey(Schema.Literals(["before-upgrade", "after-upgrade"])),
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

export const releaseTextProblem = (text: string) => {
	let fenced = false;
	for (const line of text.split("\n")) {
		if (/^\s*(?:```|~~~)/.test(line)) {
			fenced = !fenced;
		} else if (!fenced && /^#{1,6}\s/.test(line)) {
			return "Release-note text cannot contain headings; release notes add their own.";
		} else if (!fenced && /\]\((?!https?:\/\/)/.test(line)) {
			return "Link with full URLs, such as https://docs.ryot.io/…, because release notes also appear on GitHub.";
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
