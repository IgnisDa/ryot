import { test } from "bun:test";
import assert from "node:assert/strict";

import { BunFileSystem } from "@effect/platform-bun";
import { Context, Effect, FileSystem, Layer } from "effect";

import { introductionProblem } from "./repository";

test("preparation stages the matching introduction with the release and leaves later drafts alone", () =>
	Effect.runPromise(
		Effect.gen(function* () {
			const fs = Context.get(yield* Layer.build(BunFileSystem.layer), FileSystem.FileSystem);
			const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "ryot-release-" });
			const run = (...args: string[]) => {
				const result = Bun.spawnSync(args, { cwd });
				assert.equal(result.exitCode, 0, result.stderr.toString());
				return result.stdout.toString();
			};
			yield* fs.copy(import.meta.dir, `${cwd}/tooling/repository/release`);
			yield* fs.symlink(`${import.meta.dir}/../node_modules`, `${cwd}/node_modules`);
			const changes = `${cwd}/.changes`;
			yield* fs.makeDirectory(`${changes}/introductions`, { recursive: true });
			yield* fs.writeFileString(
				`${changes}/upgrade.md`,
				"---\nkind: breaking\n---\n\nUpgrade first.",
			);
			const intro = "Welcome.\n\nRead this first.\n";
			yield* fs.writeFileString(`${changes}/introductions/2.0.0.md`, intro);
			yield* fs.writeFileString(`${changes}/introductions/2.1.0.md`, "Coming later.");
			run("git", "init", "--quiet");
			run("git", "add", ".changes");
			run(
				"git",
				"-c",
				"user.name=Tester",
				"-c",
				"user.email=test@example.org",
				"commit",
				"--no-gpg-sign",
				"-m",
				"Draft notes",
			);
			run("git", "tag", "v1.0.0");

			run(process.execPath, "tooling/repository/release/prepare.ts");
			assert.ok(run("git", "show", ":releases/2.0.0/_release.md").endsWith(intro));
			assert.equal(run("git", "ls-files", ".changes"), ".changes/introductions/2.1.0.md\n");
			assert.equal(run("git", "diff", "--name-only", "--", ".changes"), "");
			const preview = run(process.execPath, "tooling/repository/release/notes.ts", "v2.0.0");
			assert.ok(preview.startsWith(intro));
			assert.ok(preview.includes("Upgrade first."));
		}).pipe(Effect.scoped),
	));

test("drafts require a canonical stable version and valid introduction Markdown", () => {
	assert.ok(introductionProblem(".changes/introductions/v2.0.0.md", "Welcome."));
	assert.ok(introductionProblem(".changes/introductions/2.0.0-beta.1.md", "Welcome."));
	assert.ok(introductionProblem(".changes/introductions/2.0.0.md", "[Upgrade](/guide)"));
});
