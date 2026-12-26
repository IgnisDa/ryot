import {
	DRAFT_READ_MAX_LINES,
	type PluginEditInput,
	type PluginReadInput,
} from "@ryot-io/contract/schema/agent-tool";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { Result } from "effect";

type DraftFileRead = Pick<PluginReadInput, "limit" | "offset"> & {
	readonly path: string;
	readonly draftRevision?: number;
};

const utf8 = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

/** A file's text, null when its contents are not UTF-8 text. */
const fileText = (bytes: Uint8Array) =>
	Result.getOrNull(Result.try({ catch: () => null, try: () => utf8.decode(bytes) }));

/** A plugin's files with their line counts, null for files that are not UTF-8 text. */
export const pluginDraftLineCounts = (tree: PluginSourceTree) =>
	Object.entries(tree).map(([path, bytes]) => ({
		path,
		lines: fileText(bytes)?.split("\n").length ?? null,
	}));

export const readPluginDraftFile = (
	tree: PluginSourceTree,
	input: DraftFileRead,
): Result.Result<{ readonly [key: string]: unknown }, Message> => {
	const bytes = new Map(Object.entries(tree)).get(input.path);
	if (bytes === undefined) {
		return Result.fail(
			kernelMessage("error.agent-tools.draft-file-not-found", { path: input.path }),
		);
	}
	const text = fileText(bytes);
	if (text === null) {
		return Result.fail(
			kernelMessage("error.agent-tools.draft-file-not-text", { path: input.path }),
		);
	}
	const lines = text.split("\n");
	const start = input.offset ?? 1;
	const selected = lines.slice(start - 1, start - 1 + (input.limit ?? DRAFT_READ_MAX_LINES));
	return Result.succeed({
		path: input.path,
		startLine: start,
		totalLines: lines.length,
		...(input.draftRevision === undefined ? {} : { draftRevision: input.draftRevision }),
		endLine: start + selected.length - 1,
		text: selected.map((line, index) => `${start + index}: ${line}`).join("\n"),
	});
};

export const applyPluginEdits = (
	tree: PluginSourceTree,
	edits: PluginEditInput["edits"],
): Result.Result<PluginSourceTree, Message> => {
	const files = new Map(Object.entries(tree));
	for (const [index, change] of edits.entries()) {
		const failed = (problem: Message) =>
			Result.fail(
				kernelMessage("error.agent-tools.draft-edit-failed", {
					problem,
					edit: index + 1,
					path: change.path,
				}),
			);
		if ("delete" in change) {
			if (!files.delete(change.path)) {
				return failed(
					kernelMessage("error.agent-tools.draft-file-not-found", { path: change.path }),
				);
			}
		} else if ("text" in change) {
			files.set(change.path, encoder.encode(change.text));
		} else {
			const bytes = files.get(change.path);
			if (bytes === undefined) {
				return failed(
					kernelMessage("error.agent-tools.draft-file-not-found", { path: change.path }),
				);
			}
			const text = fileText(bytes);
			if (text === null) {
				return failed(
					kernelMessage("error.agent-tools.draft-file-not-text", { path: change.path }),
				);
			}
			const count = text.split(change.oldText).length - 1;
			if (count === 0) {
				return failed(kernelMessage("error.agent-tools.draft-edit-text-not-found"));
			}
			if (count > 1 && change.replaceAll !== true) {
				return failed(kernelMessage("error.agent-tools.draft-edit-text-ambiguous", { count }));
			}
			files.set(change.path, encoder.encode(text.split(change.oldText).join(change.newText)));
		}
	}
	return Result.succeed(Object.fromEntries(files));
};
