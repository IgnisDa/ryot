import { Result, Schema } from "effect";
import { parse } from "yaml";

const FragmentFrontMatter = Schema.Struct({
	kind: Schema.Literals(["breaking", "security", "deprecation", "feature", "fix"]),
	audience: Schema.optionalKey(Schema.Literals(["users", "admins", "developers"])),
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

const parseYaml = (source: string): Result.Result<unknown, string> => {
	try {
		return Result.succeed(parse(source));
	} catch (error) {
		return Result.fail(`Front matter is not valid YAML: ${String(error)}`);
	}
};

const hasHeading = (body: string) => {
	let fenced = false;
	for (const line of body.split("\n")) {
		if (/^\s*(?:```|~~~)/.test(line)) {
			fenced = !fenced;
		} else if (!fenced && /^#{1,6}\s/.test(line)) {
			return true;
		}
	}
	return false;
};

export const parseFragment = (source: string): Result.Result<Fragment, string> => {
	const [, frontMatter, content] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source) ?? [];
	if (frontMatter === undefined || content === undefined) {
		return Result.fail("A fragment starts with front matter between two `---` lines.");
	}
	const body = content.trim();
	if (body.length === 0) {
		return Result.fail("A fragment needs text after its front matter.");
	}
	if (hasHeading(body)) {
		return Result.fail("Fragment text cannot contain headings; release notes add their own.");
	}
	const decoded = parseYaml(frontMatter).pipe(
		Result.flatMap((value) =>
			decodeFrontMatter(value).pipe(Result.mapError((error) => error.message)),
		),
	);
	if (Result.isFailure(decoded)) {
		return Result.fail(decoded.failure);
	}
	return Result.succeed({
		...decoded.success,
		body,
		audience: decoded.success.audience ?? "users",
	});
};
