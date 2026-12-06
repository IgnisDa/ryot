const imagePaths =
	/^(Dockerfile|\.dockerignore|bun\.lock|bunfig\.toml|package\.json|tsconfig[^/]*\.json|turbo\.json|\.oxlintrc\.json)$|^(patches|ci\/(images|oxlint))\/|^ci\/validation-plan\.cjs$|^\.github\/workflows\/(main|pr-ci|validate|image-validation|image-candidate)\.yml$/;
const kubernetesPaths = /^ci\/helm\/|^\.github\/workflows\/helm-(ci|release)\.yml$/;
const previewPaths = /^\.github\/workflows\/preview\.yml$/;
const imageWorkspaces = ["@ryot-app/kernel-backend", "@ryot-app/sandbox", "@ryot-app/server"];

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
	const workspaces = affected(filter);
	const changed = (pattern) => paths === null || paths.some((path) => pattern.test(path));
	const imageChanged = changed(imagePaths);
	const dispatchOnly = dispatch && !full;
	const runTests =
		!dispatchOnly && (imageChanged || imageWorkspaces.some((name) => workspaces.has(name)));
	const runE2e = !dispatchOnly && (imageChanged || workspaces.has("@ryot-app/e2e"));
	const runKubernetes = !dispatchOnly && (imageChanged || changed(kubernetesPaths));
	return {
		warning,
		outputs: {
			affected: filter,
			relevant:
				runTests ||
				runE2e ||
				runKubernetes ||
				workspaces.has("@ryot-app/kernel-client") ||
				changed(previewPaths),
			"run-tests": runTests,
			"run-e2e": runE2e,
			"run-kubernetes": runKubernetes,
			"run-docs": !dispatchOnly && workspaces.has("@ryot-app/docs"),
			"run-website": !dispatchOnly && workspaces.has("@ryot-app/website"),
		},
	};
}

module.exports = { planValidation };
