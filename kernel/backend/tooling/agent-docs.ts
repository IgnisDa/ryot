#!/usr/bin/env bun

import { BunRuntime, BunServices } from "@effect/platform-bun";
import { encodeUnknownJson } from "@ryot-io/ts-utils/json";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect, FileSystem, Path, Schema } from "effect";

const DOCS_SITE = "https://docs.ryot.io";
const GUIDANCE_PATH = "agents/index.md";
const SECTIONS = ["agents", "plugins/authoring", "plugins/reference"] as const;

const Frontmatter = Schema.Struct({
	title: Schema.NonEmptyString,
	description: Schema.NonEmptyString,
	sidebar: Schema.optional(Schema.Struct({ order: Schema.optional(Schema.Int) })),
});

export type AgentDocsFile = { readonly path: string; readonly source: string };

export type AgentDocsTopic = { readonly topic: string; readonly content: string };
export class AgentDocsInvalid extends Schema.TaggedError<
	AgentDocsInvalid,
	{ readonly brand: unique symbol }
>()("AgentDocsInvalid", { path: Schema.String, reason: Schema.String }) {}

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
const AGENT_DOCS_LINK = /^\/agents\/([^/#]+)\/?(#.*)?$/;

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
		const agents = AGENT_DOCS_LINK.exec(target);
		if (agents) {
			return `](${agents[1]}${agents[2] ?? ""})`;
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

export const flattenDocsPage = Effect.fn("flattenDocsPage")(function* (path: string, body: string) {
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
			return yield* new AgentDocsInvalid({ path, reason: `unsupported component: ${line.trim()}` });
		}
		if (line.trim().length === 0 && (target.at(-1) ?? "").trim().length === 0) {
			continue;
		}
		target.push(rewriteLinks(line));
	}
	if (aside !== undefined || fence !== undefined) {
		return yield* new AgentDocsInvalid({ path, reason: "unclosed aside or code fence" });
	}
	return output.join("\n").trim();
});

const docsTopic = (section: string, name: string) => {
	if (section === "agents") {
		return name;
	}
	return section === "plugins/reference" && name === "index"
		? "plugins/reference"
		: `plugins/${name}`;
};

const docsPage = Effect.fn("docsPage")(function* ({ path, source }: AgentDocsFile) {
	const [, section, name] =
		/^(agents|plugins\/authoring|plugins\/reference)\/([^/]+)\.mdx?$/.exec(path) ?? [];
	const [, yaml, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(source) ?? [];
	if (section === undefined || name === undefined || yaml === undefined || body === undefined) {
		return yield* new AgentDocsInvalid({ path, reason: "not an agent docs page" });
	}
	const frontmatter = yield* Schema.decodeUnknownEffect(Frontmatter)(Bun.YAML.parse(yaml)).pipe(
		Effect.mapError((issue) => new AgentDocsInvalid({ path, reason: issue.message })),
	);
	const content = yield* flattenDocsPage(path, body);
	return {
		path,
		body: content,
		topic: docsTopic(section, name),
		order: frontmatter.sidebar?.order ?? 0,
		section: SECTIONS.findIndex((candidate) => candidate === section),
		content: `${[`# ${frontmatter.title}`, frontmatter.description, content].filter((part) => part.length > 0).join("\n\n")}\n`,
	};
});

export const agentDocs = Effect.fn("agentDocs")(function* (files: ReadonlyArray<AgentDocsFile>) {
	const pages = yield* Effect.forEach(files, docsPage);
	const guidance = pages.find(({ path }) => path === GUIDANCE_PATH);
	if (guidance === undefined) {
		return yield* new AgentDocsInvalid({ path: GUIDANCE_PATH, reason: "missing agent guidance" });
	}
	const topics = pages.filter(({ path }) => path !== GUIDANCE_PATH);
	const seen = new Set<string>();
	for (const { path, topic } of topics) {
		if (seen.has(topic)) {
			return yield* new AgentDocsInvalid({ path, reason: `duplicate topic ${topic}` });
		}
		seen.add(topic);
	}
	return {
		guidance: guidance.body,
		topics: sortBy(topics, ["section", "order", "topic"]).map(
			({ topic, content }): AgentDocsTopic => ({ topic, content }),
		),
	};
});

const toolingPath = Effect.fn("toolingPath")(function* (relative: string) {
	const path = yield* Path.Path;
	return path.resolve(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))), relative);
});

export const readAgentDocsFiles = Effect.fn("readAgentDocsFiles")(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const root = yield* toolingPath("../../../apps/docs/src/content/docs");
	const paths = SECTIONS.flatMap((section) =>
		Array.from(new Bun.Glob(`${section}/*.{md,mdx}`).scanSync({ cwd: root, onlyFiles: true })),
	).sort(compareCodeUnits);
	return yield* Effect.forEach(paths, (docsPath) =>
		Effect.map(fs.readFileString(path.join(root, docsPath)), (source): AgentDocsFile => ({
			source,
			path: docsPath,
		})),
	);
});

if (import.meta.main) {
	BunRuntime.runMain(
		Effect.gen(function* () {
			const fs = yield* FileSystem.FileSystem;
			const { topics, guidance } = yield* agentDocs(yield* readAgentDocsFiles());
			yield* fs.writeFileString(
				yield* toolingPath("../src/modules/agent-tools/agent-docs.generated.ts"),
				`export const docsTopics: ReadonlyArray<{ readonly topic: string; readonly content: string }> = ${yield* encodeUnknownJson(topics)};\n`,
			);
			yield* fs.writeFileString(
				yield* toolingPath("../src/modules/agent-tools/agent-guidance.generated.ts"),
				`export const agentGuidance: string = ${yield* encodeUnknownJson(guidance)};\n`,
			);
			yield* Effect.logInfo("Generated agent guidance and docs topics");
		}).pipe(Effect.provide(BunServices.layer)),
	);
}
