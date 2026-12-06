import assert from "node:assert/strict";
import { dirname, join, normalize } from "node:path";

const root = new URL("..", import.meta.url).pathname;

const pluginFacingPackages = [
	"packages/plugin-kit",
	"packages/plugin-backend-sdk",
	"packages/plugin-client-sdk",
	"packages/plugin-ui-sdk",
];

const excluded =
	/(^e2e\/|^apps\/(website|docs|browser-extension|kodi)\/|^apps\/server\/src\/migrations\/|\/drizzle\/|\.generated\.|\.type-test\.tsx?$|\.(test|spec)\.tsx?$|test-support\.tsx?$|\.workload\.ts$|-route-fixtures\.ts$|\/(test|tests|testing|test-fixtures)\/)/;

const tracked = Bun.spawnSync(
	[
		"git",
		"ls-files",
		"--cached",
		"--others",
		"--exclude-standard",
		"*.ts",
		"*.tsx",
		"*.mts",
		"*.js",
		"*.mjs",
		"*.cjs",
		"*.json",
		"*.astro",
		"*.mdx",
	],
	{ cwd: root },
)
	.stdout.toString()
	.split("\n")
	.filter((file) => file !== "");

const texts = new Map(
	await Promise.all(
		tracked.map(async (file) => [file, await Bun.file(`${root}${file}`).text()] as const),
	),
);

const references = new Map<string, Set<string>>();
for (const [file, text] of texts) {
	for (const identifier of new Set(text.match(/[A-Za-z_$][\w$]*/g))) {
		references.set(identifier, (references.get(identifier) ?? new Set()).add(file));
	}
}

const exempt = new Set<string>();
for (const directory of pluginFacingPackages) {
	const manifest = JSON.parse(texts.get(`${directory}/package.json`) ?? "{}") as {
		readonly exports?: Readonly<Record<string, { readonly default?: string }>>;
	};
	for (const target of Object.values(manifest.exports ?? {})) {
		if (target.default !== undefined) {
			exempt.add(normalize(join(directory, target.default)));
		}
	}
}
for (const [file, text] of texts) {
	for (const [, specifier] of text.matchAll(/^export \* from "(\.[^"]+)";$/gm)) {
		const base = normalize(join(dirname(file), specifier ?? ""));
		for (const candidate of [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`]) {
			exempt.add(candidate);
		}
	}
}

const declaration =
	/^export (?:declare )?(?:async )?(?:const|let|function\*?|enum) ([A-Za-z_$][\w$]*)/gm;
const violations: string[] = [];
for (const [file, text] of texts) {
	if (!/\.tsx?$/.test(file) || excluded.test(file) || exempt.has(file)) {
		continue;
	}
	for (const match of text.matchAll(declaration)) {
		const name = match[1] ?? "";
		if (references.get(name)?.size !== 1) {
			continue;
		}
		const line = text.slice(0, match.index).split("\n").length;
		const localUses = text.match(new RegExp(`\\b${name.replaceAll("$", "\\$")}\\b`, "g"))?.length;
		violations.push(
			`${file}:${line} ${name}: ${(localUses ?? 0) > 1 ? "used only in its module; drop export" : "unused; delete it"}`,
		);
	}
}

assert.equal(
	violations.length,
	0,
	[
		"Exported values must have a consumer outside their module. Types and classes are exempt because declaration emit can need them, as are plugin-facing SDK entry modules and files re-exported with `export *`.",
		...violations,
	].join("\n"),
);
