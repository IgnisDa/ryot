import { test } from "bun:test";
import assert from "node:assert/strict";

import { findPreviewSource } from "./preview-source";

const head = "a".repeat(40);
const revision = "b".repeat(40);
const repository = { id: 1, default_branch: "main" };

const pull = {
	id: 2,
	state: "open",
	mergeable: true,
	merge_commit_sha: revision,
	head: { sha: head, repo: repository },
	base: { ref: "main", repo: repository },
};
const run = {
	id: 3,
	head_sha: head,
	event: "pull_request",
	conclusion: "success",
	pull_requests: [pull],
	head_repository: repository,
};
const image = (arch: string, commit: string, id: number) => ({
	id,
	expired: false,
	digest: `sha256:${"c".repeat(64)}`,
	name: `ryot-image-${commit}-${arch}.tar`,
});

function github(
	pr: ReturnType<Parameters<typeof findPreviewSource>[0]["pull"]>,
	runs: (typeof run)[],
	artifacts: Record<number, ReturnType<typeof image>[]>,
): Parameters<typeof findPreviewSource>[0] {
	return {
		pull: () => pr,
		artifacts: (id) => artifacts[id] ?? [],
		runs: (sha) => {
			assert.equal(sha, head);
			return runs;
		},
	};
}
test("selects both current merge images by artifact ID from one successful PR run", () => {
	const result = findPreviewSource(
		github(pull, [{ ...run, id: 7, event: "workflow_dispatch" }, { ...run, id: 8 }, run], {
			8: [image("amd64", head, 11), image("arm64", head, 12)],
			3: [image("amd64", revision, 4), image("arm64", revision, 5)],
			7: [image("amd64", revision, 9), image("arm64", revision, 10)],
		}),
		repository,
		"27",
	);
	assert.equal(result.number, 27);
	assert.equal(result.runId, 3);
	assert.equal(result.revision, revision);
	assert.deepEqual(result.artifactIds, [4, 5]);
});

test("requires both architectures from the same run for the current revision", () => {
	assert.throws(
		() =>
			findPreviewSource(
				github(pull, [run, { ...run, id: 6 }], {
					6: [image("arm64", revision, 7)],
					3: [image("amd64", revision, 4), image("arm64", head, 5)],
				}),
				repository,
				"27",
			),
		/both images for the current merge revision/,
	);
});

test("refuses to resolve a preview source for a fork", () => {
	assert.throws(
		() =>
			findPreviewSource(
				github({ ...pull, head: { sha: head, repo: { id: 9 } } }, [run], {}),
				repository,
				"27",
			),
		/open, same-repository PR/,
	);
});
