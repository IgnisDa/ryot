import { expect, it } from "bun:test";

import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import { assert } from "@ryot-io/testing/assert";
import { Result } from "effect";

import { applyPluginEdits, pluginDraftLineCounts, readPluginDraftFile } from "./draft-files";

const encoder = new TextEncoder();
const tree = {
	"client/logo.png": new Uint8Array([0xff, 0xfe]),
	"shared/notes.ts": encoder.encode("const a = 1;\nconst b = 1;\nexport default a;"),
};
const decode = (files: Readonly<Record<string, Uint8Array>>) =>
	Object.fromEntries(
		Object.entries(files).map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]),
	);
const edit = (edits: Parameters<typeof applyPluginEdits>[1]) => applyPluginEdits(tree, edits);

it("lists plugin files and reads numbered line ranges, with the draft revision of a draft", () => {
	expect(pluginDraftLineCounts(tree)).toEqual([
		{ lines: null, path: "client/logo.png" },
		{ lines: 3, path: "shared/notes.ts" },
	]);
	expect(
		readPluginDraftFile(tree, { limit: 1, offset: 2, draftRevision: 3, path: "shared/notes.ts" }),
	).toEqual(
		Result.succeed({
			endLine: 2,
			startLine: 2,
			totalLines: 3,
			draftRevision: 3,
			text: "2: const b = 1;",
			path: "shared/notes.ts",
		}),
	);
	expect(readPluginDraftFile(tree, { limit: 1, path: "shared/notes.ts" })).toEqual(
		Result.succeed({
			endLine: 1,
			startLine: 1,
			totalLines: 3,
			text: "1: const a = 1;",
			path: "shared/notes.ts",
		}),
	);
	expect(readPluginDraftFile(tree, { draftRevision: 3, path: "client/logo.png" })).toEqual(
		Result.fail(
			kernelMessage("error.agent-tools.draft-file-not-text", { path: "client/logo.png" }),
		),
	);
	expect(readPluginDraftFile(tree, { draftRevision: 3, path: "toString" })).toEqual(
		Result.fail(kernelMessage("error.agent-tools.draft-file-not-found", { path: "toString" })),
	);
});

it("applies replacements, writes and deletes in order", () => {
	const edited = edit([
		{ path: "shared/notes.ts", oldText: "const a = 1;", newText: "const a = 2;" },
		{ oldText: "= ", newText: "=  ", replaceAll: true, path: "shared/notes.ts" },
		{ path: "shared/util.ts", text: "export const $ = '$&';" },
		{ delete: true, path: "client/logo.png" },
	]);
	assert(Result.isSuccess(edited));
	expect(decode(edited.success)).toEqual({
		"shared/util.ts": "export const $ = '$&';",
		"shared/notes.ts": "const a =  2;\nconst b =  1;\nexport default a;",
	});
});

const editFailed = (position: number, path: string, problem: Message) =>
	Result.fail(
		kernelMessage("error.agent-tools.draft-edit-failed", { path, problem, edit: position }),
	);

it("names the first edit that cannot apply", () => {
	expect(edit([{ oldText: "= 1;", newText: "= 2;", path: "shared/notes.ts" }])).toEqual(
		editFailed(
			1,
			"shared/notes.ts",
			kernelMessage("error.agent-tools.draft-edit-text-ambiguous", { count: 2 }),
		),
	);
	expect(
		edit([
			{ newText: "let a", oldText: "const a", path: "shared/notes.ts" },
			{ newText: "let a", oldText: "const a", path: "shared/notes.ts" },
		]),
	).toEqual(
		editFailed(2, "shared/notes.ts", kernelMessage("error.agent-tools.draft-edit-text-not-found")),
	);
	expect(edit([{ delete: true, path: "missing.ts" }])).toEqual(
		editFailed(
			1,
			"missing.ts",
			kernelMessage("error.agent-tools.draft-file-not-found", { path: "missing.ts" }),
		),
	);
	expect(edit([{ oldText: "x", newText: "y", path: "client/logo.png" }])).toEqual(
		editFailed(
			1,
			"client/logo.png",
			kernelMessage("error.agent-tools.draft-file-not-text", { path: "client/logo.png" }),
		),
	);
});
