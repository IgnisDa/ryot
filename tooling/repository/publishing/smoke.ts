import { root } from "../workspaces";

type Block = { readonly code: string; readonly lang: string; readonly title: string | undefined };

const codeBlocks = (page: string) => {
	const blocks: Array<Block> = [];
	const lines = page.split("\n");
	for (let index = 0; index < lines.length; index++) {
		const open = /^(\s*)```(\w+)(.*)$/.exec(lines[index] ?? "");
		if (open === null) {
			continue;
		}
		const [, indent = "", lang = "", meta = ""] = open;
		const code: Array<string> = [];
		while (!/^\s*```\s*$/.test(lines[++index] ?? "```")) {
			code.push((lines[index] ?? "").slice(indent.length));
		}
		blocks.push({ lang, code: `${code.join("\n")}\n`, title: /title="([^"]+)"/.exec(meta)?.[1] });
	}
	return blocks;
};

const [registry, version] = Bun.argv.slice(2);
if (registry === undefined || version === undefined) {
	throw new Error("Usage: bun tooling/repository/publishing/smoke.ts <registry> <version>");
}
const {
	NPM_CONFIG_REGISTRY: _registry,
	NPM_CONFIG_USERCONFIG: _userConfig,
	...environment
} = Bun.env;

const pages = ["quick-start.mdx", "backend.mdx", "screens.md", "testing.md"];
const pageTexts = await Promise.all(
	pages.map((page) =>
		Bun.file(`${root}apps/docs/src/content/docs/plugins/authoring/${page}`).text(),
	),
);
const [quickStart = [], backend = [], screens = [], testing = []] = pageTexts.map(codeBlocks);

const project = `${(Bun.env.TMPDIR ?? "/tmp").replace(/\/$/, "")}/ryot-plugin-smoke-${crypto.randomUUID()}`;
const files = new Map<string, string>();
const changed = new Set<string>();
const set = (path: string, contents: string) => {
	files.set(path, contents);
	changed.add(path);
};
const write = () => {
	const paths = [...changed];
	changed.clear();
	return Promise.all(paths.map((path) => Bun.write(`${project}/${path}`, files.get(path) ?? "")));
};
const take = (blocks: ReadonlyArray<Block>, titles: ReadonlyArray<string>) => {
	for (const title of titles) {
		const block = blocks.find((candidate) => candidate.title === title);
		if (block === undefined) {
			throw new Error(
				`The docs no longer show ${title}; update tooling/repository/publishing/smoke.ts.`,
			);
		}
		set(title, block.code);
	}
};
const edit = (path: string, from: string | RegExp, to: string) => {
	const contents = files.get(path) ?? "";
	const edited = contents.replace(from, to);
	if (edited === contents) {
		throw new Error(
			`${path} no longer contains ${String(from)}; update tooling/repository/publishing/smoke.ts.`,
		);
	}
	set(path, edited);
};
const run = (command: Array<string>) => {
	console.log(`$ ${command.join(" ")}`);
	const result = Bun.spawnSync(command, {
		cwd: project,
		stdout: "inherit",
		stderr: "inherit",
		env: { ...environment, RYOT_VERSION: version },
	});
	if (!result.success) {
		throw new Error(`${command.join(" ")} failed; the project is kept at ${project}.`);
	}
};
const runInstalls = (blocks: ReadonlyArray<Block>) => {
	const script = blocks
		.filter(({ code, lang }) => lang === "sh" && code.includes("bun add"))
		.map(({ code }) => code.replace(/^RYOT_VERSION=.*$/m, ""))
		.join("\n");
	if (!script.includes("@ryot-io/")) {
		throw new Error(
			"The docs no longer install @ryot-io packages; update tooling/repository/publishing/smoke.ts.",
		);
	}
	run(["bash", "-euo", "pipefail", "-c", script]);
};

take(
	quickStart,
	quickStart.flatMap(({ title }) => (title === undefined ? [] : [title])),
);
set("bunfig.toml", `[install.scopes]\n"@ryot-io" = "${registry}"\n`);
await write();
runInstalls(quickStart);
run(["bun", "run", "build"]);
run(["test", "-f", "dist/yourname/houseplants.zip"]);

take(backend, ["shared/water-plant.ts", "backend/operations/water-plant.sandbox.ts"]);
take(screens, ["client/water-button.tsx"]);
take(testing, ["backend/operations/water-plant.test.ts"]);
edit(
	"manifest/plugin.ts",
	"eventSchemas: [],",
	'eventSchemas: [{ slug: "watered", propertiesSchema: { fields: {} }, name: catalogMessage("event-schema.watered.name") }],',
);
edit(
	"client/entries/home.tsx",
	"</PluginLink>",
	"</PluginLink>\n<WaterButton plantId={plant.id} />",
);
edit("client/entries/home.tsx", /^/, 'import { WaterButton } from "../water-button";\n');
edit(
	"shared/messages/en.json",
	/^\{/,
	'{\n  "home.water": "Water now",\n  "event-schema.watered.name": "Watered",',
);
await write();
runInstalls(backend);
run(["bun", "run", "build"]);
run(["bun", "test", "backend"]);

edit(
	"manifest/plugin.ts",
	"export default definePlugin({",
	'export default definePlugin({\n  dependencies: { media: { packageId: PluginPackageId.make("ryot/media"), scope: "system" } },',
);
edit("manifest/plugin.ts", /^/, 'import { PluginPackageId } from "@ryot-io/plugin-kit/schema";\n');
await write();
run(["bun", "add", "--exact", `@ryot-io/media-plugin@${version}`]);
run(["bun", "run", "build"]);

run(["rm", "-rf", project]);
console.log(`Built the documented plugin from the ${version} packages.`);
