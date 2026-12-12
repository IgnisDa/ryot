const imagePaths =
	/^(Dockerfile|bun\.lock|bunfig\.toml|package\.json|tsconfig[^/]*\.json|turbo\.json|\.oxlintrc\.json)$|^(patches|ci\/(images|oxlint)|\.github\/actions)\/|^ci\/validation-plan\.cjs$|^\.github\/workflows\/(main|pr-ci|validate|image-validation|image-candidate)\.yml$/;
const kubernetesPaths = /^ci\/helm\/|^\.github\/workflows\/helm-(ci|release)\.yml$/;
const previewPaths = /^\.github\/workflows\/preview\.yml$/;
const packagePaths =
	/^ci\/packages\/|^apps\/docs\/src\/content\/docs\/plugins\/authoring\/(quick-start\.mdx|backend\.mdx|screens\.md|testing\.md)$/;
const agentDocsPaths = /^apps\/docs\/src\/content\/docs\/(agents|plugins\/(authoring|reference))\//;

function planValidation({ eventName, ref, payload, fullValidation, affected, changedPaths }) {
	let filter = "*";
	let paths = null;
	let warning;
	const dispatch = eventName === "workflow_dispatch";
	const full = dispatch ? fullValidation : ref.startsWith("refs/tags/");
	if (!full && !dispatch) {
		try {
			const pullRequest = eventName === "pull_request";
			const before = pullRequest ? "HEAD^1" : payload.before;
			if (
				!pullRequest &&
				(!/^[a-f0-9]{40}$/.test(before ?? "") || /^0+$/.test(before) || payload.forced)
			) {
				throw new Error("Push has no reliable comparison base");
			}
			filter = `...[${before}]`;
			paths = changedPaths(before);
		} catch (error) {
			warning = `Running full validation: ${error.message}`;
		}
	}
	const changed = (pattern) => paths === null || paths.some((path) => pattern.test(path));
	const filters =
		filter !== "*" && changed(agentDocsPaths) ? [filter, "@ryot-io/kernel-backend"] : [filter];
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
			"affected-filters": filters.map((value) => `--filter=${value}`).join(" "),
			relevant:
				runIntegration ||
				runE2e ||
				runKubernetes ||
				workspaces.has("@ryot-io/kernel-client") ||
				changed(previewPaths),
			"integration-filters": integration.join(" "),
			"run-e2e": runE2e,
			"run-kubernetes": runKubernetes,
			"run-packages": runPackages,
			"run-docs": !dispatchOnly && workspaces.has("@ryot-io/docs"),
			"run-website": !dispatchOnly && workspaces.has("@ryot-io/website"),
		},
	};
}

module.exports = { planValidation };
