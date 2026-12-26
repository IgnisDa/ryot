import rootPackage from "../../package.json" with { type: "json" };

export type Workspace = { readonly directory: string; readonly manifest: Manifest };

type Manifest = {
	readonly name: string;
	readonly license?: string;
	readonly version?: string;
	readonly private?: boolean;
	readonly [key: string]: unknown;
	readonly bin?: Record<string, string>;
	readonly files?: ReadonlyArray<string>;
	readonly scripts?: Record<string, string>;
	readonly exports?: Record<string, unknown>;
	readonly dependencies?: Record<string, string>;
	readonly peerDependencies?: Record<string, string>;
	readonly publishConfig?: { readonly access?: string };
	readonly repository?: { readonly url?: string; readonly directory?: string };
};

const isManifest = (value: unknown): value is Manifest =>
	typeof value === "object" && value !== null && "name" in value && typeof value.name === "string";

export const root = new URL("../..", import.meta.url).pathname;

export const workspaceDependencies = (manifest: Manifest) =>
	Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }).filter((name) =>
		name.startsWith("@ryot-io/"),
	);

const directories = rootPackage.workspaces
	.flatMap((pattern) => Array.from(new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root })))
	.map((path) => path.slice(0, path.lastIndexOf("/")))
	.sort();
const manifests: ReadonlyArray<unknown> = await Promise.all(
	directories.map((directory) => Bun.file(`${root}${directory}/package.json`).json()),
);

export const workspaces: ReadonlyArray<Workspace> = directories.map((directory, index) => {
	const manifest = manifests[index];
	if (!isManifest(manifest)) {
		throw new Error(`${directory}/package.json has no name.`);
	}
	return { manifest, directory };
});

const published = new Map(
	workspaces
		.filter(({ manifest }) => manifest.publishConfig !== undefined)
		.map((workspace) => [workspace.manifest.name, workspace]),
);
const ordered: Array<Workspace> = [];
const visiting = new Set<Workspace>();
const visit = (workspace: Workspace) => {
	if (ordered.includes(workspace)) {
		return;
	}
	if (visiting.has(workspace)) {
		throw new Error(`Published packages depend on each other through ${workspace.manifest.name}.`);
	}
	visiting.add(workspace);
	for (const name of workspaceDependencies(workspace.manifest)) {
		const dependency = published.get(name);
		if (dependency !== undefined) {
			visit(dependency);
		}
	}
	ordered.push(workspace);
};
for (const workspace of published.values()) {
	visit(workspace);
}

/** Published workspaces, each after the published workspaces it depends on. */
export const publishedWorkspaces: ReadonlyArray<Workspace> = ordered;
