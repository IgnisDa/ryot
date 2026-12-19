import { expect, test } from "bun:test";
import { tmpdir } from "node:os";

import { Result, Schema } from "effect";

type Example = {
	code: string;
	filename?: string;
	options?: unknown[];
	errors?: { message: RegExp }[];
};
const parseResult = Schema.decodeUnknownResult(
	Schema.fromJsonString(
		Schema.Array(
			Schema.Struct({
				messages: Schema.Array(
					Schema.Struct({ message: Schema.String, ruleId: Schema.NullOr(Schema.String) }),
				),
			}),
		),
	),
);
function checkRule(
	name: string,
	cases: { valid: (string | Example)[]; invalid: (Example & { errors: { message: RegExp }[] })[] },
) {
	for (const example of [...cases.valid, ...cases.invalid]) {
		const item = typeof example === "string" ? { code: example } : example;
		const errors = item.errors ?? [];
		// @effect-diagnostics-next-line asyncFunction:off -- Bun test callback.
		test(name + " " + item.code, async () => {
			const cwd = tmpdir() + "/ryot-lint-" + crypto.randomUUID();
			try {
				const file = item.filename ?? "example.tsx";

				await Bun.write(cwd + "/" + file, item.code);
				await Bun.write(
					cwd + "/bunfig.toml",
					Bun.TOML.stringify({
						lint: {
							plugins: [import.meta.dir + "/ryot-plugin.ts"],
							rules: { ["ryot/" + name]: ["error", ...(item.options ?? [])] },
						},
					}),
				);
				const result = Bun.spawnSync([process.execPath, "lint", "-f", "json", file], { cwd });
				expect(result.exitCode, result.stderr.toString()).toBeLessThan(2);
				const diagnostics = Result.getOrThrow(parseResult(result.stdout.toString())).flatMap(
					({ messages }) => messages.filter(({ ruleId }) => ruleId === "ryot/" + name),
				);
				expect(diagnostics).toHaveLength(errors.length);
				for (const [i, error] of errors.entries()) {
					expect(diagnostics[i]?.message).toMatch(error.message);
				}
			} finally {
				await Bun.$`rm -rf ${cwd}`;
			}
		});
	}
}
const testDoubleError = { message: /Inject Effect Layers/ };

checkRule("no-test-doubles", {
	valid: [
		'import { expect, test } from "bun:test"; test("example", () => expect(1).toBe(1));',
		'import * as harness from "./harness"; harness.mock();',
		'import { TestClock } from "effect/testing"; TestClock.adjust("1 second");',
		'import { mock } from "./unrelated"; mock();',
	],
	invalid: [
		{ errors: [testDoubleError], code: 'import { mock } from "bun:test";' },
		{ errors: [testDoubleError], code: 'export { setSystemTime as setTime } from "bun:test";' },
		{ errors: [testDoubleError], code: 'export * from "@voila.dev/effect-bun-test";' },
		{
			errors: [testDoubleError],
			code: 'import { spyOn as record } from "@voila.dev/effect-bun-test";',
		},
		{ errors: [testDoubleError], code: 'import * as bun from "bun:test";' },
	],
});

const promiseChainError = { message: /do not chain \.then\/\.catch\/\.finally/ };

checkRule("no-promise-chains", {
	valid: [
		"const value = await promise;",
		"ordinary.catch(recover); unknown.then(next);",
		"const ordinary = { then() {}, toLayer() {} }; ordinary.then(next); ordinary.toLayer(run);",
		"let pending = Promise.resolve(1); pending = { then() {} }; pending.then(next);",
		'import { Effect as Fx } from "effect"; function run(Fx) { Fx.then(value, next); }',
		"const Promise = { resolve: () => ({ then() {} }) }; Promise.resolve().then(next);",
		"function run(Promise) { Promise.resolve().then(next); }",
		'import { Effect as Fx } from "effect"; Fx.catch(effect, recover);',
		'import { Effect as Fx } from "@ryot-io/plugin-kit/effect"; Fx.then(effect, next);',
		'import * as Fx from "effect/Effect"; Fx.catch(effect, recover);',
		'import * as Effects from "effect"; Effects.Effect.catch(effect, recover);',
		'import * as Kit from "@ryot-io/plugin-kit/effect"; Kit.Effect.catch(effect, recover);',
		'import { Effect as Fx } from "effect"; Fx["catch"](effect, recover);',
	],
	invalid: [
		{ errors: [promiseChainError], code: "Promise.resolve(1).then(next);" },
		{ errors: [promiseChainError], code: "new Promise(resolve => resolve(1)).catch(recover);" },
		{
			errors: [promiseChainError],
			code: "const pending = Promise.resolve(1); pending.finally(cleanup);",
		},
		{
			errors: [promiseChainError],
			code: "const pending = Promise.resolve(1); const alias = pending; alias['then'](next);",
		},
		{ errors: [promiseChainError], code: "async function load() {} load().then(next);" },
		{
			errors: [promiseChainError],
			code: 'import { Effect as Fx } from "effect"; { const Fx = Promise.resolve(1); Fx["then"](next); }',
		},
		{
			errors: [promiseChainError],
			code: "const load = async () => 1; const pending = load(); pending.catch(recover);",
		},
		{ errors: [promiseChainError], code: "Promise['resolve'](1)['finally'](cleanup);" },
		{
			errors: [promiseChainError, promiseChainError],
			code: "Promise.resolve(1).then(next).catch(recover);",
		},
	],
});

checkRule("no-workflow-to-layer", {
	valid: [
		"const unrelated = { toLayer() {} }; unrelated.toLayer(run);",
		'import { Workflow as W } from "effect/workflow"; function run(W) { const job = W.make("job", {}); job.toLayer(run); }',
		'import { Workflow } from "effect/workflow"; const job = Workflow.make("job", {}); function run(job) { job.toLayer(run); }',
	],
	invalid: [
		{
			errors: [{ message: /Register workflows with implementWorkflow/ }],
			code: 'import { Workflow as W } from "effect/workflow"; const job = W.make("job", {}); job.toLayer(run);',
		},
		{
			errors: [{ message: /Register workflows with implementWorkflow/ }],
			code: 'import * as Workflows from "effect/workflow"; const job = Workflows.Workflow.make("job", {}); const alias = job; alias["toLayer"](run);',
		},
	],
});

const manifestFile = "kernel/backend/src/modules/entities/service.ts";
const repositoryFile = "kernel/backend/src/modules/plugins/packages/repository.ts";
const allow = [
	{ owners: ["persist"], file: repositoryFile },
	{ owners: ["pluginRevisionManifest"], file: "kernel/backend/src/schema/tables/core.ts" },
	{ owners: "*", file: "kernel/backend/src/platform/db/immutable-revisions.ts" },
];
const manifestOptions = [{ allow }];
const manifestRead = { message: /Do not reference pluginRevisionManifest/ };
const manifestText = { message: /Do not read plugin_revision_manifest/ };
const revisionUpdate = { message: /Do not update plugin revisions/ };
const persistRead =
	'const persist = Effect.fn("persist")(function* () { return db.select({ manifest: schema.pluginRevisionManifest.manifest }); });';

checkRule("no-hot-manifest-read", {
	invalid: [
		{
			errors: [manifestRead],
			filename: manifestFile,
			code: 'import { pluginRevisionManifest } from "#schema"; const unused = 1;',
		},
		{
			errors: [manifestRead],
			filename: manifestFile,
			code: "const load = () => db.select().from(schema.pluginRevisionManifest);",
		},
		{
			errors: [manifestRead],
			filename: manifestFile,
			code: "const field = () => schema.pluginRevisionManifest.manifest;",
		},
		{
			errors: [manifestRead],
			filename: repositoryFile,
			options: manifestOptions,
			code: persistRead.replace("persist", "hydrate"),
		},
		{
			errors: [manifestRead],
			options: manifestOptions,
			filename: "kernel/backend/src/schema/tables/core.ts",
			code: "const load = () => pluginRevisionManifest.manifest;",
		},
		{
			errors: [manifestText],
			filename: manifestFile,
			code: 'const fragment = sql.raw("select manifest from plugin_revision_manifest");',
		},
		{
			errors: [manifestText],
			filename: manifestFile,
			code: "const fragment = () => `join plugin_revision_manifest on true`;",
		},
		{
			errors: [manifestText],
			filename: manifestFile,
			code: "const fragment = sql`select manifest from plugin_revision_manifest`;",
		},
		{
			filename: manifestFile,
			errors: [revisionUpdate],
			code: "const touch = () => db.update(pluginRevision).set({ hash });",
		},
		{
			filename: manifestFile,
			errors: [revisionUpdate, manifestRead],
			code: "const touch = () => tx.update(tables.pluginRevisionManifest);",
		},
	],
	valid: [
		{ filename: manifestFile, code: "const rows = db.select().from(schema.pluginRevision);" },
		{ code: persistRead, filename: repositoryFile, options: manifestOptions },
		{
			options: manifestOptions,
			filename: "kernel/backend/src/platform/db/immutable-revisions.ts",
			code: 'const sql = "update plugin_revision_manifest"; db.update(pluginRevision);',
		},
		{
			options: manifestOptions,
			filename: "kernel/backend/src/schema/tables/core.ts",
			code: 'export const pluginRevisionManifest = snakeCase.table("plugin_revision_manifest", { manifest: jsonb() });',
		},
		{
			code: "db.select().from(schema.pluginRevisionManifest);",
			filename: "kernel/backend/src/modules/plugins/test-support.ts",
		},
		{
			code: 'db.execute("select 1 from plugin_revision_manifest");',
			filename: "kernel/backend/src/modules/entities/service.test.ts",
		},
		{
			code: "db.update(schema.pluginRevision);",
			filename: "kernel/backend/src/testing/database.ts",
		},
		{
			code: 'const sql = "plugin_revision_manifest";',
			filename: "kernel/backend/src/drizzle/migration.ts",
		},
		{ filename: "apps/server/src/migration.ts", code: 'const sql = "plugin_revision_manifest";' },
		{
			filename: manifestFile,
			code: 'type Manifest = (typeof pluginRevisionManifest.$inferSelect)["manifest"];',
		},
		{
			filename: manifestFile,
			code: 'import type { pluginRevisionManifest } from "#schema"; type Row = pluginRevisionManifest;',
		},
		{ filename: manifestFile, code: "db.update(schema.plugin).set({ status });" },
		{
			filename: manifestFile,
			code: 'const constraint = "plugin_revision_manifest_sections_check";',
		},
	],
});

const textSizeError = { message: /theme type scale size/ };

checkRule("no-off-scale-text-size", {
	valid: [
		'const a = <p className="text-label text-text-muted pointer-fine:text-body" />;',
		'const a = <input className="bg-surface text-base pointer-fine:text-body" />;',
		'const a = "text-body pointer-coarse:text-base";',
		'const a = "text-[var(--size)] text-[color:var(--tone)] min-w-[13px]";',
		'const a = "context-[13px] rounded-sm shadow-lg max-w-xl text-smaller";',
	],
	invalid: [
		{ errors: [textSizeError], code: 'const a = <p className="font-medium text-[13px]" />;' },
		{ errors: [textSizeError], code: 'const a = clsx("block", compact && "md:text-[1.75rem]");' },
		{ errors: [textSizeError], code: "const a = `rounded ${tone} text-[0.9em]`;" },
		{ errors: [textSizeError], code: 'const base = "pointer-coarse:!text-[16px] px-2";' },
		{ errors: [textSizeError], code: 'const a = <p className="text-sm text-text-muted" />;' },
		{ errors: [textSizeError], code: 'const a = clsx("font-medium", compact && "md:text-xs");' },
		{ errors: [textSizeError], code: "const a = `${tone} text-lg/7`;" },
		{ errors: [textSizeError], code: 'const a = "font-semibold text-2xl";' },
		{ errors: [textSizeError], code: 'const a = "text-label pointer-fine:text-sm";' },
		{ errors: [textSizeError], code: 'const a = "rounded-md text-base text-text";' },
		{ errors: [textSizeError], code: 'const a = "text-base md:text-body";' },
		{ errors: [textSizeError], code: 'const a = "text-body sm:text-base";' },
	],
});

const uppercaseError = { message: /Do not uppercase or letter-space labels/ };

checkRule("no-uppercase-tracking", {
	valid: [
		'const a = <h3 className="text-label font-semibold tracking-tight normal-case" />;',
		'const a = t("settings.uppercase-title");',
		'const a = "tracking-wide-ish not-uppercase";',
	],
	invalid: [
		{ errors: [uppercaseError], code: 'const a = <h3 className="text-micro uppercase" />;' },
		{ errors: [uppercaseError], code: 'const a = cva("font-semibold sm:tracking-widest");' },
		{ errors: [uppercaseError], code: "const a = `${base} tracking-wide`;" },
		{ errors: [uppercaseError], code: 'const a = "uppercase!";' },
	],
});

const separatorError = { message: /Compose separated text in an ICU message/ };

checkRule("no-dot-separator", {
	valid: [
		'const a = <span aria-hidden="true">·</span>;',
		'const a = text("item.summary", { name, caption });',
		'const a = "Middle·dot inside a word";',
	],
	invalid: [
		{ errors: [separatorError], code: 'const META_SEPARATOR = " \\u00b7 ";' },
		{ errors: [separatorError], code: "const a = `${name} · ${caption}`;" },
		{ errors: [separatorError], code: 'const a = parts.join("·");' },
		{ errors: [separatorError], code: "const a = <p>{name} · {caption}</p>;" },
	],
});

const translatedPropError = { message: /Translate user-facing JSX attributes/ };

checkRule("no-untranslated-props", {
	valid: [
		'const input = <input className="input" placeholder={t("name")} />;',
		'const image = <img alt="" />;',
	],
	invalid: [
		{ errors: [translatedPropError], code: 'const input = <input placeholder="Name" />;' },
		{ errors: [translatedPropError], code: 'const button = <button aria-label={"Save"} />;' },
		{ errors: [translatedPropError], code: "const item = <Item title={`Edit ${name}`} />;" },
	],
});
