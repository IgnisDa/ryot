import { Schema } from "effect";

import { command, output, required } from "../github/actions";

const imagePaths =
	/^(Dockerfile|bun\.lock|bunfig\.toml|package\.json|tsconfig[^/]*\.json|turbo\.json)$|^(apps\/compiler|patches|infrastructure\/images|\.github\/actions)\/|^tooling\/repository\/ci\/((validation|github)\/|benchmarks\/image)|^\.github\/workflows\/(main|pr-ci|validate|image-validation|operational|image-candidate)\.yml$/;
const sharedCheckPaths =
	/^(bunfig\.toml|tsconfig[^/]*\.json|turbo\.json|tooling\/workspace\/(check|run|ryot-plugin)\.ts)$/;
const kubernetesPaths = /^infrastructure\/helm\/|^\.github\/workflows\/helm-(ci|release)\.yml$/;
const previewPaths = /^\.github\/workflows\/preview\.yml$/;
const packagePaths =
	/^tooling\/repository\/(?!(ci|development)\/)|^apps\/docs\/src\/content\/docs\/plugins\/authoring\/(quick-start\.mdx|backend\.mdx|screens\.md|testing\.md)$/;
const agentDocsPaths = /^apps\/docs\/src\/content\/docs\/(agents|plugins\/(authoring|reference))\//;

type Workspace = { name: string; published: boolean; integration: boolean };
export function planValidation({
	ref,
	payload,
	affected,
	eventName,
	changedPaths,
	fullValidation,
}: {
	ref: string;
	eventName: string;
	fullValidation: boolean;
	changedPaths: (base: string) => string[];
	affected: (filter: string) => Workspace[];
	payload: { before?: string; forced?: boolean };
}) {
	let filter = "*";
	let paths: null | string[] = null;
	let warning;
	const dispatch = eventName === "workflow_dispatch";
	const full = dispatch ? fullValidation : ref.startsWith("refs/tags/");
	if (!full && !dispatch) {
		try {
			const pullRequest = eventName === "pull_request";
			const before = pullRequest ? "HEAD^1" : (payload.before ?? "");
			if (
				!pullRequest &&
				(!/^[a-f0-9]{40}$/.test(before) || /^0+$/.test(before) || payload.forced)
			) {
				throw new Error("Push has no reliable comparison base");
			}
			filter = `...[${before}]`;
			paths = changedPaths(before);
		} catch (error) {
			warning = `Running full validation: ${error instanceof Error ? error.message : String(error)}`;
		}
	}
	const changed = (pattern: RegExp) => paths === null || paths.some((path) => pattern.test(path));
	if (changed(sharedCheckPaths)) {
		filter = "*";
	}
	const filters = [filter];
	if (filter !== "*" && changed(agentDocsPaths)) {
		filters.push("@ryot-io/kernel-backend");
	}
	if (filter !== "*" && changed(/^tooling\/repository\/development\//)) {
		filters.push(
			"...@ryot-io/server",
			"...@ryot-io/kernel-client",
			"...@ryot-io/browser-extension",
		);
	}
	const affectedWorkspaces = [
		...new Map(
			filters.flatMap((value) => affected(value)).map((workspace) => [workspace.name, workspace]),
		).values(),
	];
	const workspaces = new Set(affectedWorkspaces.map(({ name }) => name));
	const imageChanged = changed(imagePaths);
	const dispatchOnly = dispatch && !full;
	const integration = dispatchOnly
		? []
		: (imageChanged && filter !== "*" ? affected("*") : affectedWorkspaces)
				.filter((workspace) => workspace.integration)
				.map(({ name }) => `--filter=${name}`);
	const runIntegration = integration.length > 0;
	const runE2e = !dispatchOnly && (imageChanged || workspaces.has("@ryot-io/e2e"));
	const runKubernetes = !dispatchOnly && (imageChanged || changed(kubernetesPaths));
	const runPackages =
		!dispatchOnly &&
		(imageChanged ||
			changed(packagePaths) ||
			affectedWorkspaces.some((workspace) => workspace.published));
	return {
		warning,
		outputs: {
			"run-e2e": runE2e,
			"run-packages": runPackages,
			"run-kubernetes": runKubernetes,
			"integration-filters": integration.join(" "),
			"run-docs": !dispatchOnly && workspaces.has("@ryot-io/docs"),
			"run-website": !dispatchOnly && workspaces.has("@ryot-io/website"),
			"affected-filters": filters.map((value) => `--filter=${value}`).join(" "),
			relevant:
				runIntegration ||
				runE2e ||
				runKubernetes ||
				workspaces.has("@ryot-io/kernel-client") ||
				changed(previewPaths),
		},
	};
}

if (import.meta.main) {
	const payload: unknown = await Bun.file(required("GITHUB_EVENT_PATH")).json();
	if (
		!Schema.is(
			Schema.Struct({
				before: Schema.optional(Schema.String),
				forced: Schema.optional(Schema.Boolean),
			}),
		)(payload)
	) {
		throw new Error("Invalid event payload");
	}
	const ref = required("GITHUB_REF");
	const plan = planValidation({
		ref,
		payload,
		eventName: required("GITHUB_EVENT_NAME"),
		fullValidation: process.env.FULL_VALIDATION === "true",
		changedPaths: (base) =>
			command("git", "diff", "--name-only", "--no-renames", "-z", base, "HEAD").split("\0"),
		affected: (filter) => {
			const data: unknown = JSON.parse(
				command(process.execPath, "turbo", "ls", "--filter=" + filter, "--output=json"),
			);
			if (
				!Schema.is(
					Schema.Struct({
						packages: Schema.Struct({
							items: Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String })),
						}),
					}),
				)(data)
			) {
				throw new Error("Invalid Turbo workspace list");
			}
			return data.packages.items.map(({ name, path }) => {
				const manifest: unknown = import.meta.require("../../../../" + path + "/package.json");
				if (
					!Schema.is(
						Schema.Struct({
							publishConfig: Schema.optional(Schema.Unknown),
							scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
						}),
					)(manifest)
				) {
					throw new Error("Invalid workspace manifest");
				}
				return {
					name,
					published: manifest.publishConfig !== undefined,
					integration: typeof manifest.scripts?.["test:integration"] === "string",
				};
			});
		},
	});
	if (plan.warning) {
		console.error(plan.warning);
	}
	output(plan.outputs);
	if (plan.outputs.relevant) {
		const version = ref.startsWith("refs/tags/")
			? command("git", "describe", "--tags", "--exact-match", "--match", "v[0-9]*").trim()
			: /^version=(.+)$/m.exec(
					command(process.execPath, "tooling/repository/publishing/version.ts", "develop"),
				)?.[1];
		if (!version) {
			throw new Error("Missing build version");
		}
		output({ "build-version": version });
	}
}
