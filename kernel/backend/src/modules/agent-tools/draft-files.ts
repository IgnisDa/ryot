import type { PageDefinition } from "@ryot-io/contract/modules/pages/schemas";
import {
	DRAFT_READ_MAX_LINES,
	type DraftFileEdit,
	type PageEditInput,
	type PageReadInput,
} from "@ryot-io/contract/schema/agent-tool";
import type { Message } from "@ryot-io/i18n/message";
import { kernelMessage } from "@ryot-io/kernel-messages/message";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { Result } from "effect";
import { Base64 } from "effect/encoding";

/** How a draft stores a file's contents: `text` is null for contents that are not UTF-8 text. */
type DraftFileCodec<Contents> = {
	readonly encode: (text: string) => Contents;
	readonly text: (contents: Contents) => null | string;
};

type DraftFileRead = {
	readonly path: string;
	readonly draftRevision: number;
	readonly limit?: null | number | undefined;
	readonly offset?: null | number | undefined;
};

const utf8 = new TextDecoder("utf-8", { fatal: true });
const encoder = new TextEncoder();

const decodeUtf8 = (bytes: Uint8Array) =>
	Result.try({ catch: () => null, try: () => utf8.decode(bytes) });

const bytesText = (bytes: Uint8Array) => Result.getOrNull(decodeUtf8(bytes));

const base64Codec: DraftFileCodec<string> = {
	encode: Base64.encode,
	text: (contents) => Result.flatMap(Base64.decode(contents), decodeUtf8).pipe(Result.getOrNull),
};

const bytesCodec: DraftFileCodec<Uint8Array> = {
	text: bytesText,
	encode: (text) => encoder.encode(text),
};

const lineCounts = <Contents>(
	files: Iterable<readonly [string, Contents]>,
	codec: DraftFileCodec<Contents>,
) =>
	Array.from(files, ([path, contents]) => ({
		path,
		lines: codec.text(contents)?.split("\n").length ?? null,
	}));

const readFile = <Contents>(
	files: ReadonlyMap<string, Contents>,
	codec: DraftFileCodec<Contents>,
	input: DraftFileRead,
): Result.Result<{ readonly [key: string]: unknown }, Message> => {
	const contents = files.get(input.path);
	if (contents === undefined) {
		return Result.fail(
			kernelMessage("error.agent-tools.draft-file-not-found", { path: input.path }),
		);
	}
	const text = codec.text(contents);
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
		draftRevision: input.draftRevision,
		endLine: start + selected.length - 1,
		text: selected.map((line, index) => `${start + index}: ${line}`).join("\n"),
	});
};

const applyEdits = <Contents>(
	current: ReadonlyMap<string, Contents>,
	codec: DraftFileCodec<Contents>,
	edits: ReadonlyArray<DraftFileEdit>,
): Result.Result<ReadonlyMap<string, Contents>, Message> => {
	const files = new Map(current);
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
			files.set(change.path, codec.encode(change.text));
		} else {
			const contents = files.get(change.path);
			if (contents === undefined) {
				return failed(
					kernelMessage("error.agent-tools.draft-file-not-found", { path: change.path }),
				);
			}
			const text = codec.text(contents);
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
			files.set(change.path, codec.encode(text.split(change.oldText).join(change.newText)));
		}
	}
	return Result.succeed(files);
};

const pageFiles = (definition: PageDefinition) =>
	new Map(definition.files.map(({ path, content }) => [path, content]));

export const readPageDraft = (
	draft: {
		readonly name: string;
		readonly slug: string;
		readonly pageId: string;
		readonly draftRevision: number;
		readonly definition: PageDefinition;
	},
	input: PageReadInput,
): Result.Result<{ readonly [key: string]: unknown }, Message> => {
	const { files, ...definition } = draft.definition;
	if (input.path == null) {
		return Result.succeed({
			...definition,
			name: draft.name,
			slug: draft.slug,
			pageId: draft.pageId,
			draftRevision: draft.draftRevision,
			files: lineCounts(
				files.map(({ path, content }) => [path, content] as const),
				base64Codec,
			),
		});
	}
	return readFile(pageFiles(draft.definition), base64Codec, {
		...input,
		path: input.path,
		draftRevision: draft.draftRevision,
	});
};

export const applyPageEdits = (
	definition: PageDefinition,
	input: PageEditInput,
): Result.Result<PageDefinition, Message> =>
	Result.map(applyEdits(pageFiles(definition), base64Codec, input.edits), (files) => ({
		...definition,
		...(input.entry == null ? {} : { entry: input.entry }),
		...(input.queries == null ? {} : { queries: input.queries }),
		...(input.pluginQueries == null ? {} : { pluginQueries: input.pluginQueries }),
		...(input.pluginDependencies == null ? {} : { pluginDependencies: input.pluginDependencies }),
		files: Array.from(files, ([path, content]) => ({ path, content })),
	}));

const treeFiles = (tree: PluginSourceTree) => new Map(Object.entries(tree));

/** A plugin draft's files with their line counts, null for files that are not UTF-8 text. */
export const pluginDraftLineCounts = (tree: PluginSourceTree) =>
	lineCounts(Object.entries(tree), bytesCodec);

export const readPluginDraftFile = (tree: PluginSourceTree, input: DraftFileRead) =>
	readFile(treeFiles(tree), bytesCodec, input);

export const applyPluginEdits = (
	tree: PluginSourceTree,
	edits: ReadonlyArray<DraftFileEdit>,
): Result.Result<PluginSourceTree, Message> =>
	Result.map(applyEdits(treeFiles(tree), bytesCodec, edits), (files) => Object.fromEntries(files));
