import { test } from "bun:test";
import assert from "node:assert/strict";

import { planValidation } from "./validation-plan";

const before = "a".repeat(40);
const catalog = [
	{ published: false, integration: false, name: "@ryot-io/docs" },
	{ published: false, integration: false, name: "@ryot-io/e2e" },
	{ published: false, integration: true, name: "@ryot-io/kernel-backend" },
	{ published: false, integration: false, name: "@ryot-io/kernel-client" },
	{ published: true, integration: false, name: "@ryot-io/plugin-kit" },
	{ published: false, integration: true, name: "@ryot-io/sandbox" },
];
const everyIntegration = "--filter=@ryot-io/kernel-backend --filter=@ryot-io/sandbox";

function plan({
	payload = {},
	ref = "refs/pull/1/merge",
	eventName = "pull_request",
	...input
}: { paths?: string[]; workspaces?: string[] } & Partial<
	Omit<Parameters<typeof planValidation>[0], "affected" | "changedPaths">
>) {
	const filters: string[] = [];
	const result = planValidation({
		ref,
		payload,
		eventName,
		changedPaths: () => input.paths ?? [],
		fullValidation: input.fullValidation ?? false,
		affected: (filter) => {
			filters.push(filter);
			if (filter === "*") {
				return catalog;
			}
			const names = filter.startsWith("...[") ? (input.workspaces ?? []) : [filter];
			return catalog.filter(({ name }) => names.includes(name));
		},
	});
	return { ...result, filters };
}

test("a pull request limited to the docs builds only the docs", () => {
	const { outputs, warning, filters } = plan({
		workspaces: ["@ryot-io/docs"],
		paths: ["apps/docs/src/index.mdx"],
	});
	assert.equal(warning, undefined);
	assert.deepEqual(filters, ["...[HEAD^1]"]);
	assert.deepEqual(outputs, {
		relevant: false,
		"run-e2e": false,
		"run-docs": true,
		"run-website": false,
		"run-packages": false,
		"run-kubernetes": false,
		"integration-filters": "",
		"affected-filters": "--filter=...[HEAD^1]",
	});
});

for (const path of [
	"Dockerfile",
	"ci/benchmarks/image.sh",
	"apps/compiler/stage.sh",
	".github/actions/ci-image/action.yml",
	".github/workflows/operational.yml",
]) {
	test(`an image input change to ${path} runs every image validation`, () => {
		const { outputs, filters } = plan({ paths: [path] });
		assert.deepEqual(filters, ["...[HEAD^1]", "*"]);
		assert.equal(outputs.relevant, true);
		assert.equal(outputs["integration-filters"], everyIntegration);
		assert.equal(outputs["run-e2e"], true);
		assert.equal(outputs["run-kubernetes"], true);
	});
}

for (const path of ["tooling/lint/ryot-plugin.ts", "tooling/workspace/check.ts", "bunfig.toml"]) {
	test(`changes to ${path} select every workspace`, () => {
		const { outputs } = plan({ paths: [path] });
		assert.equal(outputs["affected-filters"], "--filter=*");
	});
}

test("an isolated lint fixture change leaves workspace selection to Turbo", () => {
	const { outputs } = plan({ paths: ["tooling/lint/ryot-plugin.test.ts"] });
	assert.equal(outputs["affected-filters"], "--filter=...[HEAD^1]");
	assert.equal(outputs.relevant, false);
});

test("an affected workspace with integration tests runs only its own in the image", () => {
	const { outputs } = plan({
		paths: ["kernel/backend/src/index.ts"],
		workspaces: ["@ryot-io/kernel-backend"],
	});
	assert.equal(outputs["integration-filters"], "--filter=@ryot-io/kernel-backend");
	assert.equal(outputs["run-e2e"], false);
	assert.equal(outputs["run-kubernetes"], false);
});

test("an affected workspace without integration tests skips the image tests", () => {
	const { outputs } = plan({
		paths: ["kernel/client/src/index.ts"],
		workspaces: ["@ryot-io/kernel-client"],
	});
	assert.equal(outputs.relevant, true);
	assert.equal(outputs["integration-filters"], "");
	assert.equal(outputs["run-e2e"], false);
});

test("an affected published package validates the published packages", () => {
	const { outputs } = plan({
		workspaces: ["@ryot-io/plugin-kit"],
		paths: ["packages/plugin-kit/src/manifest.ts"],
	});
	assert.equal(outputs["run-packages"], true);
	assert.equal(outputs["run-e2e"], false);
});

test("a change to the documented plugin validates the published packages", () => {
	const { outputs } = plan({
		workspaces: ["@ryot-io/docs"],
		paths: ["apps/docs/src/content/docs/plugins/authoring/quick-start.mdx"],
	});
	assert.equal(outputs["run-packages"], true);
	assert.equal(outputs["run-e2e"], false);
});

test("an unpublished workspace change skips the published packages", () => {
	const { outputs } = plan({
		paths: ["kernel/backend/src/index.ts"],
		workspaces: ["@ryot-io/kernel-backend"],
	});
	assert.equal(outputs["run-packages"], false);
});

test("an agent guidance docs change also validates the backend that bundles it", () => {
	const { outputs, filters } = plan({
		workspaces: ["@ryot-io/docs"],
		paths: ["apps/docs/src/content/docs/agents/index.md"],
	});
	assert.deepEqual(filters, ["...[HEAD^1]", "@ryot-io/kernel-backend"]);
	assert.equal(
		outputs["affected-filters"],
		"--filter=...[HEAD^1] --filter=@ryot-io/kernel-backend",
	);
	assert.equal(outputs["integration-filters"], "--filter=@ryot-io/kernel-backend");
	assert.equal(outputs["run-docs"], true);
});

test("a chart change runs only the Kubernetes validation", () => {
	const { outputs } = plan({ paths: ["infrastructure/helm/ryot/values.yaml"] });
	assert.equal(outputs.relevant, true);
	assert.equal(outputs["integration-filters"], "");
	assert.equal(outputs["run-kubernetes"], true);
});

test("a push compares against the previous head", () => {
	const { outputs, filters } = plan({
		eventName: "push",
		payload: { before },
		paths: ["README.md"],
		ref: "refs/heads/main",
	});
	assert.deepEqual(filters, [`...[${before}]`]);
	assert.equal(outputs.relevant, false);
});

for (const [name, payload] of new Map<string, { before: string; forced?: boolean }>([
	["a forced push", { before, forced: true }],
	["a new branch", { before: "0".repeat(40) }],
])) {
	test(`${name} falls back to full validation`, () => {
		const { outputs, warning, filters } = plan({
			payload,
			eventName: "push",
			ref: "refs/heads/main",
		});
		assert.equal(warning, "Running full validation: Push has no reliable comparison base");
		assert.deepEqual(filters, ["*"]);
		assert.equal(outputs["integration-filters"], everyIntegration);
		assert.equal(outputs["run-kubernetes"], true);
	});
}

test("a release tag validates everything without a comparison", () => {
	const { outputs, warning, filters } = plan({
		eventName: "push",
		payload: { before },
		ref: "refs/tags/v1.0.0",
	});
	assert.equal(warning, undefined);
	assert.deepEqual(filters, ["*"]);
	assert.equal(outputs["integration-filters"], everyIntegration);
	assert.equal(outputs["run-e2e"], true);
	assert.equal(outputs["run-packages"], true);
});

test("a manual run without full validation only publishes", () => {
	const { outputs } = plan({ ref: "refs/heads/main", eventName: "workflow_dispatch" });
	assert.deepEqual(outputs, {
		relevant: true,
		"run-e2e": false,
		"run-docs": false,
		"run-website": false,
		"run-packages": false,
		"run-kubernetes": false,
		"integration-filters": "",
		"affected-filters": "--filter=*",
	});
});

test("a manual full validation runs every image validation", () => {
	const { outputs } = plan({
		fullValidation: true,
		ref: "refs/heads/main",
		eventName: "workflow_dispatch",
	});
	assert.equal(outputs["integration-filters"], everyIntegration);
	assert.equal(outputs["run-e2e"], true);
	assert.equal(outputs["run-kubernetes"], true);
});
