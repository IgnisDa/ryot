type Packed = { readonly file: string; readonly name: string; readonly version: string };

const isPacked = (value: unknown): value is Packed =>
	typeof value === "object" &&
	value !== null &&
	"file" in value &&
	"name" in value &&
	"version" in value &&
	typeof value.file === "string" &&
	typeof value.name === "string" &&
	typeof value.version === "string";

const [directory, tag] = Bun.argv.slice(2);
if (directory === undefined || tag === undefined) {
	throw new Error(
		"Usage: bun tooling/repository/publishing/publish.ts <packed directory> <dist-tag>",
	);
}

const listed: unknown = await Bun.file(`${directory}/packages.json`).json();
if (!Array.isArray(listed) || !listed.every(isPacked)) {
	throw new Error(`${directory}/packages.json does not list packed packages.`);
}
let published = 0;
for (const { file, name, version } of listed) {
	const existing = Bun.spawnSync(["npm", "view", `${name}@${version}`, "version"], {
		stderr: "ignore",
	});
	if (existing.success && existing.stdout.toString().trim() === version) {
		console.log(`${name}@${version} is already published.`);
		continue;
	}
	const publish = Bun.spawnSync(
		["npm", "publish", `${directory}/${file}`, "--tag", tag, "--access", "public"],
		{ stdout: "inherit", stderr: "inherit" },
	);
	if (!publish.success) {
		throw new Error(`Publishing ${name}@${version} failed.`);
	}
	published++;
}
console.log(`Published ${published} of ${listed.length} packages under the ${tag} tag.`);
