import { BunRuntime } from "@effect/platform-bun";
import { runTests } from "@ryot-io/testing/runner";
import { Effect } from "effect";

const args = process.argv.slice(2);
const selected = args.some((arg) => arg.endsWith(".test.ts"));
BunRuntime.runMain(
	Effect.scoped(runTests({ timeout: 150_000, args: selected ? args : ["tests/e2e", ...args] })),
);
