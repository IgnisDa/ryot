import { describe, expect, it } from "bun:test";

import { Result } from "effect";

import type { NamedFragment } from "./release";
import { parseRelease, renderReleaseNotes } from "./release";

const note = (name: string, fields: Partial<NamedFragment> = {}): NamedFragment => ({
	name,
	kind: "fix",
	audience: "users",
	body: `${name} text.`,
	...fields,
});

describe("parseRelease", () => {
	it("reads the release date, intro and fragments", () => {
		const release = parseRelease([
			{ name: "_release.md", source: "---\ndate: 2026-12-08\n---\n\nThe intro.\n" },
			{ name: "plex-sync.md", source: "---\nkind: fix\n---\n\nPlex syncs again.\n" },
		]);
		expect(Result.getOrThrow(release)).toEqual({
			date: "2026-12-08",
			intro: "The intro.",
			fragments: [
				{ kind: "fix", audience: "users", name: "plex-sync.md", body: "Plex syncs again." },
			],
		});
	});

	it("reports every problem in the directory", () => {
		const release = parseRelease([
			{ name: "Plex_Sync.md", source: "---\nkind: fix\n---\n\nPlex syncs again.\n" },
			{ name: "empty.md", source: "---\nkind: fix\n---\n" },
		]);
		expect(Result.isFailure(release) ? release.failure : []).toEqual([
			"_release.md: every release has one",
			"Plex_Sync.md: name fragments <kebab-case-change>.md",
			"empty.md: A fragment needs text after its front matter.",
		]);
	});

	it("requires the release date", () => {
		const release = parseRelease([{ name: "_release.md", source: "---\ndate: soon\n---\n" }]);
		expect(Result.isFailure(release) ? release.failure : []).toEqual([
			expect.stringContaining("_release.md: "),
		]);
	});

	it("rejects headings in the introduction", () => {
		const release = parseRelease([
			{ name: "_release.md", source: "---\ndate: 2026-12-08\n---\n\n## Upgrading\n" },
		]);
		expect(Result.isFailure(release) ? release.failure : []).toEqual([
			"_release.md: Release-note text cannot contain headings; release notes add their own.",
		]);
	});
});

describe("renderReleaseNotes", () => {
	it("groups each fragment under its first matching section", () => {
		const notes = renderReleaseNotes({
			intro: "The intro.",
			fragments: [
				note("timeout", { kind: "feature" }),
				note("tokens", { audience: "admins", kind: "deprecation" }),
				note("sdk", { kind: "feature", audience: "developers" }),
				note("backup", { kind: "breaking", audience: "admins", action: "before-upgrade" }),
				note("proxy", { kind: "security", action: "after-upgrade" }),
				note("crash"),
				note("schema", { kind: "breaking" }),
			],
		});
		expect(notes).toBe(
			[
				"The intro.",
				"## Before you upgrade\n\n- backup text.",
				"## After upgrading\n\n- proxy text.",
				"## For developers\n\n- sdk text.",
				"## Breaking changes\n\n- schema text.",
				"## Deprecations\n\n- tokens text.",
				"## New\n\n- timeout text.",
				"## Fixed\n\n- crash text.",
			].join("\n\n"),
		);
	});

	it("nests sections under the requested heading level", () => {
		expect(renderReleaseNotes({ intro: "", fragments: [note("crash")] }, 4)).toBe(
			"#### Fixed\n\n- crash text.",
		);
	});

	it("orders entries by kind, then audience, then name", () => {
		const notes = renderReleaseNotes({
			intro: "",
			fragments: [
				note("b", { kind: "fix", audience: "developers" }),
				note("c", { kind: "feature", audience: "developers" }),
				note("a", { kind: "fix", audience: "developers" }),
			],
		});
		expect(notes).toBe("## For developers\n\n- c text.\n- a text.\n- b text.");
	});

	it("credits reporters and links advisories", () => {
		const single = note("upload", {
			kind: "security",
			advisory: "GHSA-h7f3-wvfx-9r6g",
			credits: ["dquangpt", "nobin-sh"],
		});
		const multiline = note("tokens", {
			credits: ["akash111-hue"],
			body: "Set your own token:\n\n```bash\nTOKEN=value\n```",
		});
		expect(renderReleaseNotes({ intro: "", fragments: [single] })).toBe(
			"## Security\n\n- upload text. See [GHSA-h7f3-wvfx-9r6g](https://github.com/IgnisDa/ryot/security/advisories/GHSA-h7f3-wvfx-9r6g). Thanks to @dquangpt and @nobin-sh.",
		);
		expect(renderReleaseNotes({ intro: "", fragments: [multiline] })).toBe(
			"## Fixed\n\n- Set your own token:\n\n  ```bash\n  TOKEN=value\n  ```\n\n  Thanks to @akash111-hue.",
		);
	});
});
