const assert = require("node:assert/strict");
const { test } = require("node:test");

const { planValidation } = require("./validation-plan.cjs");

const before = "a".repeat(40);
const catalog = [
	{ name: "@ryot-app/docs", integration: false, published: false },
	{ name: "@ryot-app/e2e", integration: false, published: false },
	{ name: "@ryot-app/kernel-backend", integration: true, published: false },
	{ name: "@ryot-app/kernel-client", integration: false, published: false },
	{ name: "@ryot-app/plugin-kit", integration: false, published: true },
	{ name: "@ryot-app/sandbox", integration: true, published: false },
];
const everyIntegration = "--filter=@ryot-app/kernel-backend --filter=@ryot-app/sandbox";

function plan({ eventName = "pull_request", ref = "refs/pull/1/merge", payload = {}, ...input }) {
	const filters = [];
	const result = planValidation({
		eventName,
		ref,
		payload,
		fullValidation: input.fullValidation ?? false,
		affected: (filter) => {
			filters.push(filter);
			return filter === "*"
				? catalog
				: catalog.filter(({ name }) => (input.workspaces ?? []).includes(name));
		},
		changedPaths: () => input.paths ?? [],
	});
	return { ...result, filters };
}

test("a pull request limited to the docs builds only the docs", () => {
	const { outputs, warning, filters } = plan({
		paths: ["apps/docs/src/index.mdx"],
		workspaces: ["@ryot-app/docs"],
	});
	assert.equal(warning, undefined);
	assert.deepEqual(filters, ["...[HEAD^1]"]);
	assert.deepEqual(outputs, {
		affected: "...[HEAD^1]",
		relevant: false,
		"integration-filters": "",
		"run-e2e": false,
		"run-kubernetes": false,
		"run-packages": false,
		"run-docs": true,
		"run-website": false,
	});
});

test("an image input change runs every image validation", () => {
	const { outputs, filters } = plan({ paths: ["Dockerfile"] });
	assert.deepEqual(filters, ["...[HEAD^1]", "*"]);
	assert.equal(outputs.relevant, true);
	assert.equal(outputs["integration-filters"], everyIntegration);
	assert.equal(outputs["run-e2e"], true);
	assert.equal(outputs["run-kubernetes"], true);
});

test("an affected workspace with integration tests runs only its own in the image", () => {
	const { outputs } = plan({
		paths: ["kernel/backend/src/index.ts"],
		workspaces: ["@ryot-app/kernel-backend"],
	});
	assert.equal(outputs["integration-filters"], "--filter=@ryot-app/kernel-backend");
	assert.equal(outputs["run-e2e"], false);
	assert.equal(outputs["run-kubernetes"], false);
});

test("an affected workspace without integration tests skips the image tests", () => {
	const { outputs } = plan({
		paths: ["kernel/client/src/index.ts"],
		workspaces: ["@ryot-app/kernel-client"],
	});
	assert.equal(outputs.relevant, true);
	assert.equal(outputs["integration-filters"], "");
	assert.equal(outputs["run-e2e"], false);
});

test("an affected published package validates the published packages", () => {
	const { outputs } = plan({
		paths: ["packages/plugin-kit/src/manifest.ts"],
		workspaces: ["@ryot-app/plugin-kit"],
	});
	assert.equal(outputs["run-packages"], true);
	assert.equal(outputs["run-e2e"], false);
});

test("a change to the documented plugin validates the published packages", () => {
	const { outputs } = plan({
		paths: ["apps/docs/src/content/docs/plugins/authoring/quick-start.mdx"],
		workspaces: ["@ryot-app/docs"],
	});
	assert.equal(outputs["run-packages"], true);
	assert.equal(outputs.relevant, false);
});

test("an unpublished workspace change skips the published packages", () => {
	const { outputs } = plan({
		paths: ["kernel/backend/src/index.ts"],
		workspaces: ["@ryot-app/kernel-backend"],
	});
	assert.equal(outputs["run-packages"], false);
});

test("a chart change runs only the Kubernetes validation", () => {
	const { outputs } = plan({ paths: ["ci/helm/ryot/values.yaml"] });
	assert.equal(outputs.relevant, true);
	assert.equal(outputs["integration-filters"], "");
	assert.equal(outputs["run-kubernetes"], true);
});

test("a push compares against the previous head", () => {
	const { outputs, filters } = plan({
		eventName: "push",
		ref: "refs/heads/main",
		payload: { before },
		paths: ["README.md"],
	});
	assert.deepEqual(filters, [`...[${before}]`]);
	assert.equal(outputs.relevant, false);
});

for (const [name, payload] of [
	["a new branch", { before: "0".repeat(40) }],
	["a forced push", { before, forced: true }],
]) {
	test(`${name} falls back to full validation`, () => {
		const { outputs, warning, filters } = plan({
			eventName: "push",
			ref: "refs/heads/main",
			payload,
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
		ref: "refs/tags/v1.0.0",
		payload: { before },
	});
	assert.equal(warning, undefined);
	assert.deepEqual(filters, ["*"]);
	assert.equal(outputs["integration-filters"], everyIntegration);
	assert.equal(outputs["run-e2e"], true);
	assert.equal(outputs["run-packages"], true);
});

test("a manual run without full validation only publishes", () => {
	const { outputs } = plan({ eventName: "workflow_dispatch", ref: "refs/heads/main" });
	assert.deepEqual(outputs, {
		affected: "*",
		relevant: true,
		"integration-filters": "",
		"run-e2e": false,
		"run-kubernetes": false,
		"run-packages": false,
		"run-docs": false,
		"run-website": false,
	});
});

test("a manual full validation runs every image validation", () => {
	const { outputs } = plan({
		eventName: "workflow_dispatch",
		ref: "refs/heads/main",
		fullValidation: true,
	});
	assert.equal(outputs["integration-filters"], everyIntegration);
	assert.equal(outputs["run-e2e"], true);
	assert.equal(outputs["run-kubernetes"], true);
});
