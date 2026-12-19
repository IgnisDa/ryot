import { BunRuntime, BunServices } from "@effect/platform-bun";
import { publishedWorkspaces, root, type Workspace } from "@ryot-io/repository/workspaces";
import { encodeUnknownJson } from "@ryot-io/ts-utils/json";
import { Effect, FileSystem, Path } from "effect";

import rootPackage from "../../package.json" with { type: "json" };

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

const [version, output] = Bun.argv.slice(2);
if (version === undefined || output === undefined) {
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

const catalog = new Map(Object.entries(rootPackage.catalog));
const pin = (name: string, range: string) => {
	if (range.startsWith("workspace:")) {
		return version;
	}
	if (range === "catalog:") {
		const value = catalog.get(name);
		if (value === undefined) {
			throw new Error(`Missing catalog entry for ${name}`);
		}
		return value;
	}
	return range;
};
const pinned = (dependencies: undefined | Record<string, string>) =>
	dependencies === undefined
		? undefined
		: Object.fromEntries(
				Object.entries(dependencies).map(([name, range]) => [name, pin(name, range)]),
			);
const exclusions = [
	"!**/*.test.ts",
	"!**/*.test.tsx",
	"!**/*.type-test.ts",
	"!**/*.test-support.ts",
	"!**/*.test-support.tsx",
	"!**/fixtures/**",
	"!**/test-fixtures/**",
];

const pack = Effect.gen(function* () {
	const fs = yield* FileSystem.FileSystem;
	const path = yield* Path.Path;
	const destination = path.resolve(output);
	yield* fs.makeDirectory(destination, { recursive: true });
	const packed: Array<{ file: string; name: string; version: string }> = [];
	for (const workspace of publishedWorkspaces) {
		const { manifest, directory } = workspace;
		const {
			files = [],
			private: _private,
			scripts: _scripts,
			devDependencies: _devDependencies,
			...published
		} = manifest;
		const stage = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-pack-" });
		for (const entry of [...files, "LICENSE", "README.md"]) {
			yield* fs.copy(path.join(root, directory, entry), path.join(stage, entry));
		}
		yield* fs.writeFileString(
			path.join(stage, "package.json"),
			yield* encodeUnknownJson({
				...published,
				version,
				files: [...files, ...exclusions],
				dependencies: pinned(published.dependencies),
				peerDependencies: pinned(published.peerDependencies),
			}),
		);
		run(["bun", "pm", "pack", "--quiet", "--destination", destination], stage);
		const file = `${manifest.name.slice(1).replace("/", "-")}-${version}.tgz`;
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
	yield* fs.writeFileString(`${destination}/packages.json`, yield* encodeUnknownJson(packed));
	yield* Effect.logInfo(`Packed ${packed.length} packages at ${version} into ${destination}.`);
});
BunRuntime.runMain(pack.pipe(Effect.scoped, Effect.provide(BunServices.layer)));
