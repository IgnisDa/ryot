import { Schema } from "effect";

import { api, output, required } from "./actions";

const idSchema = Schema.Struct({ id: Schema.Finite });
const repositorySchema = Schema.Struct({ id: Schema.Finite, default_branch: Schema.String });
const artifactSchema = Schema.Struct({
	id: Schema.Finite,
	name: Schema.String,
	expired: Schema.Boolean,
	digest: Schema.optional(Schema.NullOr(Schema.String)),
});
const runSchema = Schema.Struct({
	id: Schema.Finite,
	event: Schema.String,
	head_sha: Schema.String,
	conclusion: Schema.String,
	pull_requests: Schema.Array(idSchema),
	head_repository: Schema.NullOr(idSchema),
});
const pullSchema = Schema.Struct({
	id: Schema.Finite,
	state: Schema.String,
	mergeable: Schema.NullOr(Schema.Boolean),
	merge_commit_sha: Schema.NullOr(Schema.String),
	head: Schema.Struct({ sha: Schema.String, repo: Schema.NullOr(idSchema) }),
	base: Schema.Struct({ ref: Schema.String, repo: Schema.NullOr(idSchema) }),
});
type Source = {
	pull: (number: number) => typeof pullSchema.Type;
	runs: (head: string) => Iterable<typeof runSchema.Type>;
	artifacts: (id: number) => Iterable<typeof artifactSchema.Type>;
};
const isCommit = (value: null | string): value is string => /^[a-f0-9]{40}$/.test(value ?? "");

export function findPreviewSource(
	github: Source,
	repository: typeof repositorySchema.Type,
	input: string,
) {
	const source = currentPreviewRevision(github, repository, input);
	for (const run of github.runs(source.head)) {
		if (
			run.event !== "pull_request" ||
			run.conclusion !== "success" ||
			run.head_repository?.id !== source.repositoryId ||
			run.head_sha !== source.head ||
			!run.pull_requests.some((item) => item.id === source.prId)
		) {
			continue;
		}
		const artifacts = Array.from(github.artifacts(run.id));
		const images = ["amd64", "arm64"].map((arch) =>
			artifacts.find(
				(artifact) =>
					artifact.name === `ryot-image-${source.revision}-${arch}.tar` &&
					!artifact.expired &&
					/^sha256:[a-f0-9]{64}$/.test(artifact.digest ?? ""),
			),
		);
		if (images.every((image) => image !== undefined)) {
			return { ...source, runId: run.id, artifactIds: images.map((image) => image.id) };
		}
	}
	throw new Error("No successful PR validation run has both images for the current merge revision");
}

function currentPreviewRevision(
	github: Source,
	repository: typeof repositorySchema.Type,
	input: string,
) {
	const number = Number(input);
	if (!/^[1-9][0-9]*$/.test(input) || !Number.isSafeInteger(number)) {
		throw new Error("PR number must be a positive integer");
	}

	const pull = github.pull(number);
	if (
		pull.state !== "open" ||
		pull.head.repo?.id !== repository.id ||
		pull.base.repo?.id !== repository.id ||
		pull.base.ref !== repository.default_branch
	) {
		throw new Error(
			"Preview publication requires an open, same-repository PR targeting the default branch",
		);
	}
	if (!pull.mergeable || !isCommit(pull.merge_commit_sha) || !isCommit(pull.head.sha)) {
		throw new Error("GitHub has no validated merge revision for this PR");
	}
	return {
		number,
		prId: pull.id,
		head: pull.head.sha,
		repositoryId: repository.id,
		revision: pull.merge_commit_sha,
	};
}

if (import.meta.main) {
	const repository = api("", repositorySchema);
	const input = required("PR_NUMBER");
	const github: Source = {
		pull: (number) => api("/pulls/" + number, pullSchema),
		*artifacts(id) {
			for (let page = 1; ; page++) {
				const { artifacts } = api(
					"/actions/runs/" + id + "/artifacts?per_page=100&page=" + page,
					Schema.Struct({ artifacts: Schema.Array(artifactSchema) }),
				);
				yield* artifacts;
				if (artifacts.length < 100) {
					return;
				}
			}
		},
		*runs(head) {
			for (let page = 1; ; page++) {
				const { workflow_runs } = api(
					"/actions/workflows/pr-ci.yml/runs?event=pull_request&status=success&head_sha=" +
						head +
						"&per_page=100&page=" +
						page,
					Schema.Struct({ workflow_runs: Schema.Array(runSchema) }),
				);
				yield* workflow_runs;
				if (workflow_runs.length < 100) {
					return;
				}
			}
		},
	};
	if (process.argv[2] === "verify") {
		if (
			currentPreviewRevision(github, repository, input).revision !== required("EXPECTED_REVISION")
		) {
			throw new Error("The PR changed while preparing the preview");
		}
	} else {
		const source = findPreviewSource(github, repository, input);
		const image = "ghcr.io/" + required("GITHUB_REPOSITORY").toLowerCase() + "-preview";
		output({
			repository: image,
			"run-id": source.runId,
			revision: source.revision,
			tag: "pr-" + source.number,
			"artifact-ids": source.artifactIds.join(","),
		});
	}
}
