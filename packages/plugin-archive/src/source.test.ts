import { describe, expect, test } from "bun:test";

import { canonicalFileSetHash } from "@ryot-io/ts-utils/crypto";

import {
	PLUGIN_SOURCE_LIMITS,
	pluginSourceHash,
	pluginSourcePathIssue,
	pluginSourceTreeIssues,
} from "./source";

const encoder = new TextEncoder();

describe("plugin source trees", () => {
	test("admits authoring sources and catalogs, but not tests, fixtures or generated files", () => {
		expect(
			[
				"manifest/plugin.ts",
				"manifest/queries.ts",
				"backend/main.sandbox.ts",
				"shared/util.ts",
				"shared/messages/en.json",
				"shared/messages/pt-BR.json",
				"client/entries/home.tsx",
				"client/logo.svg",
			].map(pluginSourcePathIssue),
		).toEqual(Array.from({ length: 8 }, () => null));
		expect(
			[
				"package.json",
				"manifest/plugin.tsx",
				"backend/data.json",
				"backend/main.test.ts",
				"backend/history.test-support.ts",
				"backend/fixtures/sample.ts",
				"client/test-fixtures/page.tsx",
				"shared/messages.generated.ts",
				"shared/messages/nested/en.json",
				"./manifest/plugin.ts",
				"manifest\\plugin.ts",
				`shared/${"a".repeat(PLUGIN_SOURCE_LIMITS.maxPathBytes)}.ts`,
			].map((path) => pluginSourcePathIssue(path) === null),
		).toEqual(Array.from({ length: 12 }, () => false));
	});

	test("rejects paths with control characters, including NUL", () => {
		expect(
			["shared/a\u0000.ts", "shared/a\nb.ts", "shared/a\u007f.ts", "shared/a\u0085.ts"].map(
				(path) => pluginSourcePathIssue(path)?.includes("control character"),
			),
		).toEqual([true, true, true, true]);
	});

	test("reports oversized files and trees", () => {
		const oversized = new Uint8Array(PLUGIN_SOURCE_LIMITS.maxFileBytes + 1);
		expect(
			pluginSourceTreeIssues({ "shared/large.ts": oversized, "notes.md": new Uint8Array() }),
		).toMatchObject([
			{ path: "notes.md", code: "source-path-invalid" },
			{ path: "shared/large.ts", code: "source-file-bytes-exceeded" },
		]);
		const files = Object.fromEntries(
			Array.from({ length: 17 }, (_, index) => [
				`shared/part-${index}.ts`,
				new Uint8Array(PLUGIN_SOURCE_LIMITS.maxFileBytes),
			]),
		);
		expect(pluginSourceTreeIssues(files)).toEqual([
			{
				code: "source-bytes-exceeded",
				message: `The source is larger than ${PLUGIN_SOURCE_LIMITS.maxTotalBytes} bytes`,
			},
		]);
	});

	test("hashes paths and bytes independently of their order", () => {
		const tree = { "shared/b.ts": encoder.encode("b"), "manifest/plugin.ts": encoder.encode("é") };
		expect(pluginSourceHash(tree)).toBe(
			pluginSourceHash({
				"shared/b.ts": tree["shared/b.ts"],
				"manifest/plugin.ts": tree["manifest/plugin.ts"],
			}),
		);
		expect(pluginSourceHash(tree)).toBe(
			canonicalFileSetHash([
				{ contents: "b", path: "shared/b.ts" },
				{ contents: "é", path: "manifest/plugin.ts" },
			]),
		);
		expect(pluginSourceHash(tree)).not.toBe(
			pluginSourceHash({ ...tree, "shared/b.ts": new Uint8Array([0xff]) }),
		);
	});
});
