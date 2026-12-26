#!/usr/bin/env bun
import { run } from "./run";

const projects = [".", ...Bun.argv.slice(2)];
for (const project of projects) {
	run(process.execPath, "--cwd", project, "--check");
}
run(process.execPath, "fmt", ".", "--check");
run(process.execPath, "lint", ".");
for (const project of projects) {
	run(
		"effect-tsgo",
		"diagnostics",
		"--project",
		project + "/tsconfig.json",
		"--strict",
		"--format",
		"text",
	);
}
