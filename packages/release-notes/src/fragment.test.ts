import { describe, expect, it } from "bun:test";

import { Result } from "effect";

import { parseFragment } from "./fragment";

const fragment = (frontMatter: string, body = "Collections can be shared with other users.") =>
	`---\n${frontMatter}\n---\n\n${body}\n`;

const failure = (source: string) => {
	const parsed = parseFragment(source);
	expect(Result.isFailure(parsed)).toBe(true);
	return Result.isFailure(parsed) ? parsed.failure : "";
};

describe("parseFragment", () => {
	it("defaults the audience to users and trims the text", () => {
		expect(Result.getOrThrow(parseFragment(fragment("kind: feature")))).toEqual({
			kind: "feature",
			audience: "users",
			body: "Collections can be shared with other users.",
		});
	});

	it("keeps every optional field of a security note", () => {
		const parsed = parseFragment(
			fragment(
				"kind: security\naudience: admins\naction: after-upgrade\nadvisory: GHSA-h7f3-wvfx-9r6g\ncredits: [dquangpt]",
			),
		);
		expect(Result.getOrThrow(parsed)).toMatchObject({
			kind: "security",
			audience: "admins",
			credits: ["dquangpt"],
			action: "after-upgrade",
			advisory: "GHSA-h7f3-wvfx-9r6g",
		});
	});

	it("allows headings inside fenced code", () => {
		const body =
			"Set your own token:\n\n```bash\n# TMDB\nMOVIES_AND_SHOWS_TMDB_ACCESS_TOKEN=token\n```";
		expect(Result.isSuccess(parseFragment(fragment("kind: deprecation", body)))).toBe(true);
	});

	it("rejects fragments that the release notes cannot render", () => {
		expect(failure("kind: feature\n\nNo front matter.")).toContain("front matter between");
		expect(failure(fragment("kind: feature", " "))).toContain("needs text");
		expect(failure(fragment("kind: feature", "## Collections\n\nShared."))).toContain("headings");
		expect(failure(fragment("kind: [feature"))).toContain("not valid YAML");
		expect(failure(fragment("kind: feature", "See [Sharing](/concepts/sharing/)."))).toContain(
			"full URLs",
		);
		const linked = fragment(
			"kind: feature",
			"See [Sharing](https://docs.ryot.io/concepts/sharing/).",
		);
		expect(Result.isSuccess(parseFragment(linked))).toBe(true);
	});

	it("rejects an advisory on a note that is not about security", () => {
		expect(failure(fragment("kind: fix\nadvisory: GHSA-h7f3-wvfx-9r6g"))).toContain(
			"Only security notes name an advisory",
		);
	});
});
