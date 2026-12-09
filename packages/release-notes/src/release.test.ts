import { describe, expect, it } from "bun:test";

import { formatVersion } from "@ryot-io/contract/modules/system/version";
import { Result } from "effect";

import type { NamedFragment } from "./release";
import { inAppRelease, parseRelease, parseReleases, renderReleaseNotes } from "./release";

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
			{ name: "plex-sync.md", source: "---\nkind: fix\n---\n\nPlex syncs again.\n" },
			{ name: "_release.md", source: "---\ndate: 2026-12-08\n---\n\nThe intro.\n" },
			{ name: "jellyfin-sync.md", source: "---\nkind: fix\n---\n\nJellyfin syncs again.\n" },
		]);
		expect(Result.getOrThrow(release)).toEqual({
			date: "2026-12-08",
			intro: "The intro.",
			fragments: [
				{ kind: "fix", audience: "users", name: "jellyfin-sync.md", body: "Jellyfin syncs again." },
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

describe("parseReleases", () => {
	const intro = "---\ndate: 2026-12-08\n---\n";

	it("reads every release directory, newest first", () => {
		const releases = parseReleases([
			{ source: intro, path: "releases/11.0.10/_release.md" },
			{ source: intro, path: "releases/11.0.9/_release.md" },
			{ source: intro, path: "releases/11.1.0/_release.md" },
		]);
		expect(Result.getOrThrow(releases).map(({ version }) => formatVersion(version))).toEqual([
			"11.1.0",
			"11.0.10",
			"11.0.9",
		]);
	});

	it("names the directory of every problem", () => {
		const releases = parseReleases([
			{ source: intro, path: "releases/v11/_release.md" },
			{ source: intro, path: "releases/11.0.0-beta.1/_release.md" },
			{ source: "---\nkind: fix\n---\n", path: "releases/11.0.0/notes.md" },
		]);
		expect(Result.isFailure(releases) ? releases.failure : []).toEqual([
			"releases/v11: name release directories <major>.<minor>.<patch>",
			"releases/11.0.0-beta.1: name release directories <major>.<minor>.<patch>",
			"releases/11.0.0/_release.md: every release has one",
			"releases/11.0.0/notes.md: A fragment needs text after its front matter.",
		]);
	});
});

describe("inAppRelease", () => {
	it("keeps the entries for users, grouped and with their credits", () => {
		expect(
			inAppRelease({
				date: "2026-12-08",
				intro: "The intro.",
				version: { minor: 1, patch: 0, major: 11, prerelease: undefined },
				fragments: [
					note("sdk", { kind: "feature", audience: "developers" }),
					note("proxy", { audience: "admins", action: "after-upgrade" }),
					note("crash", { credits: ["dquangpt"] }),
					note("cache", { action: "after-upgrade" }),
				],
			}),
		).toEqual({
			version: "11.1.0",
			date: "2026-12-08",
			intro: "The intro.",
			sections: [
				{ section: "after-upgrade", entries: ["cache text."] },
				{ section: "fix", entries: ["crash text. Thanks to @dquangpt."] },
			],
		});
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

	it("orders entries by kind, then audience, keeping their given order", () => {
		const notes = renderReleaseNotes({
			intro: "",
			fragments: [
				note("b", { kind: "fix", audience: "developers" }),
				note("c", { kind: "feature", audience: "developers" }),
				note("a", { kind: "fix", audience: "developers" }),
				note("d", { audience: "admins" }),
				note("e"),
			],
		});
		expect(notes).toBe(
			"## For developers\n\n- c text.\n- b text.\n- a text.\n\n## Fixed\n\n- e text.\n- d text.",
		);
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
