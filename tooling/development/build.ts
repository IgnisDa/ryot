import { $ } from "bun";

import { configuredVersion } from "./version";

let version = configuredVersion;
if (version === undefined) {
	const described =
		await $`git describe --tags --long --always --match 'v[0-9]*' --abbrev=12 --dirty`.text();
	version = described.trim();
}

const result = Bun.spawnSync([process.execPath, "turbo", "run", "build", ...Bun.argv.slice(2)], {
	stdin: "inherit",
	stdout: "inherit",
	stderr: "inherit",
	env: { ...process.env, RYOT_VERSION: version },
});
process.exit(result.exitCode);
