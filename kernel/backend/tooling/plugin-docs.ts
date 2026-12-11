#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { encodeUnknownJson } from "@ryot-io/ts-utils/json";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect, FileSystem, Path, Schema } from "effect";

const DOCS_SITE = "https://docs.ryot.io";
const SECTIONS = ["authoring", "reference"] as const;

const Frontmatter = Schema.Struct({
	title: Schema.NonEmptyString,
	description: Schema.NonEmptyString,
	sidebar: Schema.optional(Schema.Struct({ order: Schema.optional(Schema.Int) })),
});

export type PluginDocsFile = { readonly path: string; readonly source: string };

export type PluginDocsTopic = { readonly topic: string; readonly content: string };
export class PluginDocsInvalid extends Schema.TaggedError<
	PluginDocsInvalid,
	{ readonly brand: unique symbol }
>()("PluginDocsInvalid", { path: Schema.String, reason: Schema.String }) {}

const FENCE = /^\s*(`{3,}|~{3,})/;
const IMPORT = /^import\s.+\sfrom\s+["'][^"']+["'];?\s*$/;
const WRAPPER = /^\s*<\/?(?:Steps|FileTree)>\s*$/;
const ASIDE_OPEN = /^\s*<Aside(\s[^>]*)?>\s*$/;
const ASIDE_CLOSE = /^\s*<\/Aside>\s*$/;
const DIRECTIVE_OPEN = /^:::(note|tip|caution|danger)(?:\[(.*)\])?\s*$/;
const DIRECTIVE_CLOSE = /^:::\s*$/;
const COMPONENT = /^\s*<\/?[A-Z]/;
const SITE_LINK = /\]\((\/[^)\s]*)\)/g;
const PLUGIN_DOCS_LINK = /^\/plugins\/(?:authoring|reference)\/([^/#]+)\/?(#.*)?$/;
const REFERENCE_INDEX_LINK = /^\/plugins\/reference\/?(#.*)?$/;

const attribute = (attributes: string, name: string) =>
	new RegExp(`\\b${name}="([^"]*)"`).exec(attributes)?.[1];

const asideHeading = (type: string, title: string | undefined) =>
	`> **${title ?? `${type.charAt(0).toUpperCase()}${type.slice(1)}`}**`;

const rewriteLinks = (line: string) =>
	line.replaceAll(SITE_LINK, (_, target: string) => {
		const page = PLUGIN_DOCS_LINK.exec(target);
		if (page) {
			return `](plugins/${page[1]}${page[2] ?? ""})`;
		}
		const index = REFERENCE_INDEX_LINK.exec(target);
		return index ? `](plugins/reference${index[1] ?? ""})` : `](${DOCS_SITE}${target})`;
	});

const dedent = (lines: ReadonlyArray<string>) => {
	const indents = lines
		.filter((line) => line.trim().length > 0)
		.map((line) => line.length - line.trimStart().length);
	const indent = indents.length === 0 ? 0 : Math.min(...indents);
	return lines.map((line) => line.slice(indent));
};

/**
 * A docs page's body as plain Markdown: top-level imports dropped, `Steps` and `FileTree` unwrapped,
 * asides turned into block quotes, repeated blank lines collapsed and site links turned into
 * `plugins/<slug>` topics or absolute URLs. Fenced code is kept as written.
 */
export const flattenPluginDoc = Effect.fn("flattenPluginDoc")(function* (
	path: string,
	body: string,
) {
	const output: string[] = [];
	let fence: string | undefined;
	let aside: undefined | { lines: string[]; readonly close: RegExp; readonly heading: string };
	for (const line of body.split("\n")) {
		const marker = FENCE.exec(line)?.[1];
		const fenced = fence !== undefined;
		if (marker !== undefined && (fence === undefined || marker.startsWith(fence))) {
			fence = fence === undefined ? marker : undefined;
		}
		const target = aside?.lines ?? output;
		if (fenced || marker !== undefined) {
			target.push(line);
			continue;
		}
		if (aside?.close.test(line)) {
			output.push(
				aside.heading,
				">",
				...dedent(aside.lines).map((text) => (text.length > 0 ? `> ${text}` : ">")),
			);
			aside = undefined;
			continue;
		}
		const directive = DIRECTIVE_OPEN.exec(line);
		const opened = directive ? undefined : ASIDE_OPEN.exec(line);
		if (aside === undefined && (directive || opened)) {
			aside = directive
				? {
						lines: [],
						close: DIRECTIVE_CLOSE,
						heading: asideHeading(directive[1] ?? "note", directive[2]),
					}
				: {
						lines: [],
						close: ASIDE_CLOSE,
						heading: asideHeading(
							attribute(opened?.[1] ?? "", "type") ?? "note",
							attribute(opened?.[1] ?? "", "title"),
						),
					};
			continue;
		}
		if (aside === undefined && IMPORT.test(line)) {
			continue;
		}
		if (WRAPPER.test(line)) {
			continue;
		}
		if (COMPONENT.test(line)) {
			return yield* new PluginDocsInvalid({
				path,
				reason: `unsupported component: ${line.trim()}`,
			});
		}
		if (line.trim().length === 0 && (target.at(-1) ?? "").trim().length === 0) {
			continue;
		}
		target.push(rewriteLinks(line));
	}
	if (aside !== undefined || fence !== undefined) {
		return yield* new PluginDocsInvalid({ path, reason: "unclosed aside or code fence" });
	}
	return output.join("\n").trim();
});

/** The `read_docs` topic of a page under `plugins/authoring` or `plugins/reference`. */
export const pluginDocsTopic = Effect.fn("pluginDocsTopic")(function* ({
	path,
	source,
}: PluginDocsFile) {
	const [, section, name] = /^(authoring|reference)\/([^/]+)\.mdx?$/.exec(path) ?? [];
	const [, yaml, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source) ?? [];
	if (section === undefined || name === undefined || yaml === undefined || body === undefined) {
		return yield* new PluginDocsInvalid({ path, reason: "not a plugin docs page" });
	}
	const frontmatter = yield* Schema.decodeUnknownEffect(Frontmatter)(Bun.YAML.parse(yaml)).pipe(
		Effect.mapError((issue) => new PluginDocsInvalid({ path, reason: issue.message })),
	);
	const content = yield* flattenPluginDoc(path, body);
	return {
		order: frontmatter.sidebar?.order ?? 0,
		section: SECTIONS.findIndex((candidate) => candidate === section),
		topic: section === "reference" && name === "index" ? "plugins/reference" : `plugins/${name}`,
		content: `${[`# ${frontmatter.title}`, frontmatter.description, content].filter((part) => part.length > 0).join("\n\n")}\n`,
	};
});

/** The plugin docs topics, authoring pages then reference pages, each in sidebar order. */
export const pluginDocsTopics = Effect.fn("pluginDocsTopics")(function* (
	files: ReadonlyArray<PluginDocsFile>,
) {
	const topics = yield* Effect.forEach(files, pluginDocsTopic);
	const seen = new Set<string>();
	for (const [index, { topic }] of topics.entries()) {
		if (seen.has(topic)) {
			return yield* new PluginDocsInvalid({
				path: files[index]?.path ?? topic,
				reason: `duplicate topic ${topic}`,
			});
		}
		seen.add(topic);
	}
	return sortBy(topics, ["section", "order", "topic"]).map(
		({ topic, content }): PluginDocsTopic => ({ topic, content }),
	);
});

/** Every page under the docs site's `plugins/authoring` and `plugins/reference`. */
export const readPluginDocsFiles = Effect.fn("readPluginDocsFiles")(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const root = path.resolve(
		path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
		"../../../apps/docs/src/content/docs/plugins",
	);
	const paths = [
		...new Bun.Glob(`{${SECTIONS.join(",")}}/*.{md,mdx}`).scanSync({ cwd: root, onlyFiles: true }),
	].sort(compareCodeUnits);
	return yield* Effect.forEach(paths, (docsPath) =>
		Effect.map(fs.readFileString(path.join(root, docsPath)), (source): PluginDocsFile => ({
			source,
			path: docsPath,
		})),
	);
});

if (import.meta.main) {
	BunRuntime.runMain(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const path = yield* Path.Path;
			const topics = yield* pluginDocsTopics(yield* readPluginDocsFiles());
			yield* fs.writeFileString(
				path.resolve(
					path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))),
					"../src/modules/agent-tools/plugin-docs.generated.ts",
				),
				`export const pluginDocsTopics: ReadonlyArray<{ readonly topic: string; readonly content: string }> = ${yield* encodeUnknownJson(topics)};\n`,
			);
			yield* Effect.logInfo("Generated plugin docs topics");
		}).pipe(Effect.provide(BunServices.layer)),
	);
}
