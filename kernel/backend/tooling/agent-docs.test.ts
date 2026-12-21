import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { PluginPackageId } from "@ryot-io/contract/schema/brands";
import { compileClientPluginModule } from "@ryot-io/plugin-build/client/module";
import { compilerPlatformLayer } from "@ryot-io/plugin-build/vite/platform";
import { clientDeclarationHash } from "@ryot-io/plugin-client-contract";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Effect, Layer } from "effect";

import { agentDocs, readAgentDocsFiles } from "./agent-docs";

const page = [
	"---",
	"title: Grow plants",
	"description: Water them on time.",
	"sidebar:",
	"  order: 2",
	"---",
	"",
	'import { Aside, FileTree, Steps } from "@astrojs/starlight/components";',
	"",
	"Read [screens](/plugins/authoring/screens#device-storage), the [reference](/plugins/reference/),",
	"[execute](/agents/execute#limits), [guidance](/agents/),",
	"[keys](/self-hosting/pro-key), [above](#tree) and [Bun](https://bun.sh).",
	"",
	"<FileTree>",
	"",
	"- plants/",
	"  - manifest/",
	"",
	"</FileTree>",
	"",
	"<Steps>",
	"",
	"1. Write it:",
	"",
	'   ```tsx title="client/home.tsx"',
	'   import { Button } from "@ryot-io/plugin-ui-sdk";',
	"",
	"",
	"   <Button />",
	"   ```",
	"",
	"</Steps>",
	"",
	'<Aside type="caution" title="Keep data">',
	"  Removing types deletes data.",
	"",
	"  See [data](/plugins/reference/data-contracts).",
	"</Aside>",
	"",
	"<Aside>",
	"  Plants need light.",
	"</Aside>",
	"",
	":::tip[Water]",
	"Not too much.",
	":::",
	"",
].join("\n");

const guidancePage = {
	path: "agents/index.md",
	source:
		"---\ntitle: Guidance\ndescription: For agents.\n---\nRead [screens](/plugins/authoring/screens).\n",
};

it.effect("flattens docs pages into the agent guidance and topics of plain Markdown", () =>
	Effect.gen(function* () {
		const { topics, guidance } = yield* agentDocs([
			{ source: page, path: "plugins/authoring/garden.mdx" },
			guidancePage,
			{
				path: "plugins/reference/index.mdx",
				source: "---\ntitle: Reference\ndescription: All rules.\n---\n",
			},
		]);
		expect(guidance).toBe("Read [screens](plugins/screens).");
		expect(topics.find(({ topic }) => topic === "plugins/reference")?.content).toContain(
			"# Reference",
		);
		const garden = topics.find(({ topic }) => topic === "plugins/garden")?.content;
		for (const link of [
			"[screens](plugins/screens#device-storage)",
			"[reference](plugins/reference)",
			"[execute](execute#limits)",
			"[guidance](https://docs.ryot.io/agents/)",
			"[keys](https://docs.ryot.io/self-hosting/pro-key)",
			"[above](#tree)",
			"[Bun](https://bun.sh)",
			"[data](plugins/data-contracts)",
		]) {
			expect(garden).toContain(link);
		}
		expect(garden).toMatch(
			/ {3}```tsx title="client\/home\.tsx"\n {3}import \{ Button \} from "@ryot-io\/plugin-ui-sdk";\n\n+ {3}<Button \/>\n {3}```/,
		);
		expect(garden).toContain("- plants/\n  - manifest/");
		expect(garden).toContain("1. Write it:");
		expect(garden).not.toMatch(
			/<\/?(?:Aside|FileTree|Steps)\b|@astrojs\/starlight\/components|:::tip/,
		);
		expect(garden).toContain("> **Keep data**\n>\n> Removing types deletes data.");
		expect(garden).toContain("> **Note**\n>\n> Plants need light.");
		expect(garden).toContain("> **Water**\n>\n> Not too much.");
	}),
);

it.effect("refuses components it cannot flatten, topics two pages share and missing guidance", () =>
	Effect.gen(function* () {
		const component = yield* Effect.flip(
			agentDocs([
				guidancePage,
				{
					path: "plugins/authoring/tabs.mdx",
					source: "---\ntitle: Tabs\ndescription: Tabbed.\n---\n<Tabs>\n</Tabs>\n",
				},
			]),
		);
		expect(component).toMatchObject({
			path: "plugins/authoring/tabs.mdx",
			reason: "unsupported component: <Tabs>",
		});
		const source = "---\ntitle: Same\ndescription: Twice.\n---\n";
		const duplicate = yield* Effect.flip(
			agentDocs([
				guidancePage,
				{ source, path: "plugins/authoring/same.md" },
				{ source, path: "plugins/reference/same.md" },
			]),
		);
		expect(duplicate).toMatchObject({ path: "plugins/reference/same.md" });
		const missing = yield* Effect.flip(agentDocs([{ source, path: "agents/execute.md" }]));
		expect(missing).toMatchObject({ path: "agents/index.md", reason: "missing agent guidance" });
	}),
);

layer(Layer.merge(BunServices.layer, compilerPlatformLayer))((test) => {
	test.effect(
		"compiles the screen presentation examples",
		() =>
			Effect.gen(function* () {
				const { topics } = yield* agentDocs(yield* readAgentDocsFiles());
				const screens = topics.find(({ topic }) => topic === "plugins/screens")?.content ?? "";
				const start = screens.indexOf("## Present data");
				const section = screens.slice(start, screens.indexOf("\n## ", start + 1));
				const examples = [...section.matchAll(/```tsx\n([\s\S]*?)\n```/g)].map(
					([, source = ""]) => source,
				);
				expect(start).toBeGreaterThan(-1);
				expect(examples.length).toBeGreaterThan(0);
				for (const source of examples) {
					const entry = "client/page.tsx";
					const result = yield* compileClientPluginModule({
						catalog: {},
						kind: "plugin",
						publicExports: { page: { entry, kind: "page" } },
						files: { [entry]: new TextEncoder().encode(source) },
						packageId: PluginPackageId.make("reference/examples"),
						clientDeclarationHash: clientDeclarationHash({ homeView: null }),
					});
					expect(result.artifact.files.some(({ name }) => name === "module.js")).toBe(true);
				}
			}),
		{ timeout: 180_000 },
	);
});
