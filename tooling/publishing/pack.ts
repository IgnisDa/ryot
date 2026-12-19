import { publishedWorkspaces, root, type Workspace } from "@ryot-io/repository/workspaces";

const run = (command: Array<string>, cwd = root) => {
	const result = Bun.spawnSync(command, { cwd, stdout: "inherit", stderr: "inherit" });
	if (!result.success) {
		throw new Error(`${command.join(" ")} failed in ${cwd}`);
	}
};

const exportTargets = (value: unknown): Array<string> => {
	if (typeof value === "string") {
		return [value];
	}
	return typeof value === "object" && value !== null
		? Object.values(value).flatMap(exportTargets)
		: [];
};

const missingEntries = (workspace: Workspace, entries: ReadonlySet<string>) =>
	[
		...exportTargets(workspace.manifest.exports ?? {}),
		...(workspace.manifest.bin === undefined ? [] : Object.values(workspace.manifest.bin)),
	]
		.map((target) => target.replace(/^\.\//, ""))
		.filter((target) => {
			const [prefix = "", suffix = ""] = target.split("*");
			return target.includes("*")
				? ![...entries].some((entry) => entry.startsWith(prefix) && entry.endsWith(suffix))
				: !entries.has(target);
		});

const [version, destination] = Bun.argv.slice(2);
if (version === undefined || destination === undefined) {
	throw new Error("Usage: bun tooling/publishing/pack.ts <version> <destination>");
}

const filters = (selected: ReadonlyArray<Workspace>) =>
	selected.map(({ manifest }) => `--filter=${manifest.name}`);
run([
	"bun",
	"turbo",
	"run",
	"generate",
	"--output-logs=errors-only",
	...filters(publishedWorkspaces),
]);
run([
	"bun",
	"turbo",
	"run",
	"build",
	"--output-logs=errors-only",
	...filters(
		publishedWorkspaces.filter(({ manifest }) => manifest.files?.includes("dist") === true),
	),
]);

const pinned = (dependencies: undefined | Record<string, string>) =>
	dependencies === undefined
		? undefined
		: Object.fromEntries(
				Object.entries(dependencies).map(([name, range]) => [
					name,
					range.startsWith("workspace:") ? version : range,
				]),
			);

const manifestPaths = publishedWorkspaces.map(
	({ directory }) => `${root}${directory}/package.json`,
);
const originals = await Promise.all(manifestPaths.map((path) => Bun.file(path).text()));
const packed: Array<{ file: string; name: string; version: string }> = [];
try {
	await Promise.all(
		publishedWorkspaces.map(({ manifest }, index) => {
			const {
				private: _private,
				scripts: _scripts,
				devDependencies: _devDependencies,
				...published
			} = manifest;
			return Bun.write(
				manifestPaths[index] ?? "",
				`${JSON.stringify(
					{
						...published,
						version,
						dependencies: pinned(published.dependencies),
						peerDependencies: pinned(published.peerDependencies),
					},
					null,
					"\t",
				)}\n`,
			);
		}),
	);
	for (const workspace of publishedWorkspaces) {
		const file = `${workspace.manifest.name.slice(1).replace("/", "-")}-${version}.tgz`;
		run(
			["bun", "pm", "pack", "--quiet", "--destination", destination],
			`${root}${workspace.directory}`,
		);
		const listing = Bun.spawnSync(["tar", "-tzf", `${destination}/${file}`]);
		const entries = new Set(
			listing.stdout
				.toString()
				.split("\n")
				.map((entry) => entry.replace(/^package\//, "")),
		);
		const missing = missingEntries(workspace, entries);
		if (!listing.success || missing.length > 0) {
			throw new Error(`${file} is missing ${missing.join(", ") || "its contents"}.`);
		}
		packed.push({ file, version, name: workspace.manifest.name });
	}
} finally {
	await Promise.all(manifestPaths.map((path, index) => Bun.write(path, originals[index] ?? "")));
}
await Bun.write(`${destination}/packages.json`, `${JSON.stringify(packed, null, "\t")}\n`);
console.log(`Packed ${packed.length} packages at ${version} into ${destination}.`);
