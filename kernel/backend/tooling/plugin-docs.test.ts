import { expect } from "bun:test";

import { BunServices } from "@effect/platform-bun";
import { sortBy } from "@ryot-io/ts-utils/lodash";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Effect } from "effect";

import { pluginDocsTopics, readPluginDocsFiles } from "./plugin-docs";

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

it.effect("flattens a docs page into a topic of plain Markdown", () =>
	Effect.gen(function* () {
		const [garden, backend, index, cli] = yield* pluginDocsTopics([
			{
				path: "reference/cli.md",
				source: "---\ntitle: CLI\ndescription: Run it.\nsidebar:\n  order: 9\n---\nBody\n",
			},
			{ source: page, path: "authoring/garden.mdx" },
			{
				path: "reference/index.mdx",
				source: "---\ntitle: Reference\ndescription: All rules.\nsidebar:\n  order: 0\n---\n",
			},
			{
				path: "authoring/backend.mdx",
				source: "---\ntitle: Backend\ndescription: Scripts.\nsidebar:\n  order: 6\n---\nScripts.\n",
			},
		]);
		expect([garden?.topic, backend?.topic, index?.topic, cli?.topic]).toEqual([
			"plugins/garden",
			"plugins/backend",
			"plugins/reference",
			"plugins/cli",
		]);
		expect(garden?.content).toBe(
			[
				"# Grow plants",
				"",
				"Water them on time.",
				"",
				"Read [screens](plugins/screens#device-storage), the [reference](plugins/reference),",
				"[keys](https://docs.ryot.io/self-hosting/pro-key), [above](#tree) and [Bun](https://bun.sh).",
				"",
				"- plants/",
				"  - manifest/",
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
				"> **Keep data**",
				">",
				"> Removing types deletes data.",
				">",
				"> See [data](plugins/data-contracts).",
				"",
				"> **Note**",
				">",
				"> Plants need light.",
				"",
				"> **Water**",
				">",
				"> Not too much.",
				"",
			].join("\n"),
		);
		expect(index?.content).toBe("# Reference\n\nAll rules.\n");
	}),
);

it.effect("refuses components it cannot flatten and topics two pages share", () =>
	Effect.gen(function* () {
		const component = yield* Effect.flip(
			pluginDocsTopics([
				{
					path: "authoring/tabs.mdx",
					source: "---\ntitle: Tabs\ndescription: Tabbed.\n---\n<Tabs>\n</Tabs>\n",
				},
			]),
		);
		expect(component).toMatchObject({
			path: "authoring/tabs.mdx",
			reason: "unsupported component: <Tabs>",
		});
		const source = "---\ntitle: Same\ndescription: Twice.\n---\n";
		const duplicate = yield* Effect.flip(
			pluginDocsTopics([
				{ source, path: "authoring/same.md" },
				{ source, path: "reference/same.md" },
			]),
		);
		expect(duplicate).toMatchObject({ path: "reference/same.md" });
	}),
);

layer(BunServices.layer)((test) => {
	test.effect("maps every plugin authoring and reference page to its own topic", () =>
		Effect.gen(function* () {
			const files = yield* readPluginDocsFiles();
			const topics = yield* pluginDocsTopics(files);
			expect(sortBy(topics.map(({ topic }) => topic))).toEqual(
				sortBy(
					files.map(({ path }) =>
						path === "reference/index.mdx"
							? "plugins/reference"
							: `plugins/${path.replace(/^[^/]+\//, "").replace(/\.mdx?$/, "")}`,
					),
				),
			);
			expect(topics.map(({ topic }) => topic)).toContain("plugins/with-agents");
		}),
	);
});
