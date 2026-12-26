export function run(...command: [string, ...string[]]) {
	const result = Bun.spawnSync(command, { stdout: "inherit", stderr: "inherit" });
	if (!result.success) {
		process.exit(result.exitCode);
	}
}
