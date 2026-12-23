import { bunVersion, rustVersion } from "./toolchain";

const failures: string[] = [];
const available = (command: string, ...args: string[]) =>
	Bun.which(command) !== null &&
	Bun.spawnSync([command, ...args], { stdout: "ignore", stderr: "ignore" }).success;
if (Bun.version !== bunVersion) {
	failures.push(`Install Bun ${bunVersion}. Found ${Bun.version}.`);
}
if (!available("git", "--version")) {
	failures.push("Install Git.");
}
if (!available("node", "--version")) {
	failures.push("Install Node.js for the workspace tools.");
}
if (Bun.which("node-gyp") && !available("node-gyp", "--version")) {
	console.warn(
		"The node-gyp executable on PATH is broken. Select a working node-gyp before installing native dependencies.",
	);
}
if (!available("docker", "info")) {
	failures.push("Install Docker and start the Docker daemon.");
}
if (!available("docker", "compose", "version")) {
	failures.push("Install the Docker Compose plugin.");
}
if (
	["rustc", "cargo", "cargo-clippy", "rustfmt"].some(
		(tool) => !available("rustup", "which", "--toolchain", rustVersion, tool),
	)
) {
	failures.push(
		`Install rustup and run rustup toolchain install ${rustVersion} --component clippy,rustfmt.`,
	);
}
if (!available("cc", "--version") || !available("c++", "--version")) {
	failures.push("Install the platform C and C++ build tools for the sandbox.");
}
for (const tool of ["turbo", "effect-tsgo", "ryot-check"]) {
	if (!Bun.which(tool, { PATH: "node_modules/.bin" })) {
		failures.push(`Missing ${tool}. Run bun install --frozen-lockfile.`);
	}
}
if (failures.length > 0) {
	console.error(failures.join("\n"));
	process.exit(1);
}
console.log(`Development prerequisites available (Bun ${bunVersion}, Rust ${rustVersion}).`);
