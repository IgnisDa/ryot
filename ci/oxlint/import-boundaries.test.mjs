import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, it } from "node:test";

const root = join(import.meta.dirname, "../..");
const { overrides } = JSON.parse(readFileSync(join(root, ".oxlintrc.json"), "utf8"));
const workspace = mkdtempSync(join(tmpdir(), "ryot-import-boundaries-"));

const fixtures = {
	"kernel/client/src/modules/imports/allowed.ts": ["@ryot-app/ryotql-recipes/import-sources"],
	"kernel/client/src/modules/imports/restricted.ts": [
		"#/modules/integrations",
		"#/modules/integrations/service",
		"../integrations",
		"../integrations/service",
	],
	"kernel/client/src/modules/integrations/allowed.ts": ["#/modules/imports/readiness-presentation"],
	"kernel/client/src/modules/shell/restricted.ts": [
		"#/modules/pages",
		"#/modules/pages/documents/state",
		"../pages",
		"../pages/runtime/document-host",
	],
	"plugins/media/shared/allowed.test.ts": ["@ryot-app/plugin-backend-sdk/core"],
	"kernel/sandbox/src/host/allowed.ts": ["@ryot-app/plugin-backend-sdk/core", "../protocol/wire"],
	"plugins/media/shared/restricted.ts": [
		"@ryot-app/plugin-backend-sdk/core",
		"../manifest/plugin",
		"@ryot-app/ryotql",
		"effect",
	],
	"plugins/media/backend/allowed.ts": [
		"@ryot-app/plugin-kit/ryotql",
		"@ryot-app/plugin-kit/effect",
		"@ryot-app/plugin-backend-sdk/core",
	],
	"plugins/media/backend/allowed.test.ts": ["@ryot-app/contract/schema/brands"],
	"plugins/media/backend/allowed.test-support.ts": ["@ryot-app/contract/schema/brands"],
	"plugins/media/backend/restricted.ts": [
		"@ryot-app/contract/schema/brands",
		"@ryot-app/ryotql-recipes/saved-views",
		"effect",
		"effect/Schema",
	],
	"plugins/media/client/restricted.ts": ["@ryot-app/contract", "@ryot-app/ryotql/authoring"],
	"plugins/media/manifest/allowed.test.ts": [
		"@ryot-app/kernel-backend/modules/scripts/plugin-load.test-support",
	],
	"kernel/backend/src/platform/workflow/allowed.ts": [
		"@ryot-app/contract/modules/scripts/wire",
		"../database/session",
	],
	"plugins/media/manifest/restricted.ts": [
		"@ryot-app/kernel-backend/modules/scripts/plugin-load.test-support",
		"../backend/scripts/search",
		"@ryot-app/contract/modules/plugins/manifest",
		"@ryot-app/ryotql-recipes/entity-browser-sources",
		"@ryot-app/config",
	],
	"plugins/media/manifest/allowed.ts": ["@ryot-app/plugin-kit/config"],
	"kernel/backend/src/modules/integrations/allowed.ts": [
		"#modules/imports/integration-ingestion",
		"../imports/ingestion-lifecycle",
		"#modules/imports/runtime/recovery-cursor",
	],
	"kernel/backend/src/modules/integrations/allowed.test.ts": ["#modules/imports/repository"],
	"kernel/backend/src/modules/integrations/restricted.ts": [
		"#modules/imports/repository",
		"#modules/imports/runtime/source-state-store",
		"../imports/execution-service",
	],
	"kernel/backend/src/platform/workflow/restricted.ts": [
		"#modules/entities/service",
		"#boot/layers",
		"../../modules/entities/service",
		"../../boot/layers",
	],
	"kernel/sandbox/src/host/restricted.ts": [
		"@ryot-app/kernel-backend/modules/scripts/executions/service",
		"../../../backend/src/modules/scripts/executions/service",
	],
};

writeFileSync(
	join(workspace, ".oxlintrc.json"),
	JSON.stringify({
		overrides: overrides.filter(
			(override) => !Object.keys(override.rules).some((rule) => rule.startsWith("ryot/")),
		),
	}),
);
for (const [file, specifiers] of Object.entries(fixtures)) {
	mkdirSync(join(workspace, dirname(file)), { recursive: true });
	writeFileSync(
		join(workspace, file),
		specifiers.map((specifier) => `import "${specifier}";\n`).join(""),
	);
}

after(() => rmSync(workspace, { force: true, recursive: true }));

it("restricts every spelling of a boundary crossing outside tests", () => {
	const { stdout } = spawnSync(join(root, "node_modules/.bin/oxlint"), ["-f", "json", "."], {
		cwd: workspace,
		encoding: "utf8",
	});
	const restricted = JSON.parse(stdout)
		.diagnostics.map(
			(diagnostic) => `${diagnostic.filename}: ${diagnostic.message.match(/'(.+)'/)[1]}`,
		)
		.toSorted();
	const expected = Object.entries(fixtures)
		.filter(([file]) => file.endsWith("/restricted.ts"))
		.flatMap(([file, specifiers]) => specifiers.map((specifier) => `${file}: ${specifier}`))
		.toSorted();
	assert.deepEqual(restricted, expected);
});
