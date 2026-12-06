const assert = require("node:assert/strict");
const { test } = require("node:test");

const { planValidation } = require("./validation-plan.cjs");

const before = "a".repeat(40);

function plan({ eventName = "pull_request", ref = "refs/pull/1/merge", payload = {}, ...input }) {
	const filters = [];
	const result = planValidation({
		eventName,
		ref,
		payload,
		fullValidation: input.fullValidation ?? false,
		affected: (filter) => {
			filters.push(filter);
			return new Set(input.workspaces ?? []);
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
		"run-tests": false,
		"run-e2e": false,
		"run-kubernetes": false,
		"run-docs": true,
		"run-website": false,
	});
});

test("an image input change runs every image validation", () => {
	const { outputs } = plan({ paths: ["Dockerfile"] });
	assert.equal(outputs.relevant, true);
	assert.equal(outputs["run-tests"], true);
	assert.equal(outputs["run-e2e"], true);
	assert.equal(outputs["run-kubernetes"], true);
});

test("an affected image workspace runs the image tests without e2e or Kubernetes", () => {
	const { outputs } = plan({
		paths: ["kernel/backend/src/index.ts"],
		workspaces: ["@ryot-app/kernel-backend"],
	});
	assert.equal(outputs["run-tests"], true);
	assert.equal(outputs["run-e2e"], false);
	assert.equal(outputs["run-kubernetes"], false);
});

test("a chart change runs only the Kubernetes validation", () => {
	const { outputs } = plan({ paths: ["ci/helm/ryot/values.yaml"] });
	assert.equal(outputs.relevant, true);
	assert.equal(outputs["run-tests"], false);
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
		assert.equal(outputs["run-tests"], true);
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
	assert.equal(outputs["run-e2e"], true);
});

test("a manual run without full validation only publishes", () => {
	const { outputs } = plan({
		eventName: "workflow_dispatch",
		ref: "refs/heads/main",
		workspaces: ["@ryot-app/kernel-client", "@ryot-app/docs", "@ryot-app/kernel-backend"],
	});
	assert.deepEqual(outputs, {
		affected: "*",
		relevant: true,
		"run-tests": false,
		"run-e2e": false,
		"run-kubernetes": false,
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
	assert.equal(outputs["run-tests"], true);
	assert.equal(outputs["run-e2e"], true);
	assert.equal(outputs["run-kubernetes"], true);
});
