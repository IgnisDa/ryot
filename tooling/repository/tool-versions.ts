import assert from "node:assert/strict";

import rootPackage from "../../package.json" with { type: "json" };

const root = new URL("../..", import.meta.url).pathname;
const paths = (...patterns: Array<string>) =>
	patterns.flatMap((pattern) => Array.from(new Bun.Glob(pattern).scanSync({ cwd: root })));
const dockerfiles = paths("Dockerfile", "apps/*/Dockerfile", "infrastructure/images/*.Dockerfile");
const workflowFiles = paths(".github/workflows/*.yml");
const texts = await Promise.all(
	[...dockerfiles, ...workflowFiles].map((path) => Bun.file(`${root}${path}`).text()),
);
const files = (list: Array<string>, start: number) =>
	list.map((path, index) => ({ path, text: texts[start + index] ?? "" }));

const bun = rootPackage.packageManager.replace(/^bun@/, "");
const bunImages = files(dockerfiles, 0).flatMap(({ path, text }) =>
	[...text.matchAll(/^FROM oven\/bun:([^\s-]+)/gm)].map((match) => ({ path, version: match[1] })),
);
assert.ok(bunImages.length > 0, "Expected Dockerfiles built on oven/bun images.");
assert.deepEqual(
	bunImages.filter(({ version }) => version !== bun),
	[],
	`Dockerfiles must build on the packageManager Bun version ${bun}.`,
);

const workflows = files(workflowFiles, dockerfiles.length);
assert.deepEqual(
	workflows.flatMap(({ path, text }) =>
		[...text.matchAll(/^\s*(?:runs-on|- runner|runner):\s*([^\s#]+)/gm)]
			.map((match) => match[1] ?? "")
			.filter((runner) => !runner.startsWith("${{") && !/^ubuntu-24\.04(-arm)?$/.test(runner))
			.map((runner) => `${path}: ${runner}`),
	),
	[],
	"Workflows must run on the pinned ubuntu-24.04 runner images.",
);

const helm = new Set(
	workflows.flatMap(({ text }) =>
		[...text.matchAll(/azure\/setup-helm@[^\n]*\n\s*with:\n\s*version:\s*(\S+)/g)].map(
			(match) => match[1],
		),
	),
);
assert.equal(helm.size, 1, `Workflows must pin one Helm version, found ${[...helm].join(", ")}.`);
