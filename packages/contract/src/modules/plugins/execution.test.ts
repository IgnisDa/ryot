import { expect, it } from "bun:test";

import {
	hasReachableExternalEffects,
	hasValidExecutableDependencies,
	KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW,
	selectSourcePlan,
	type SourcePlan,
	sourceRequirements,
} from "./execution";
import type { SandboxExecutionMetadata } from "./execution-metadata";

const script = (
	slug: string,
	requiredPluginConfigKeys: string[],
	executableDependencies: SandboxExecutionMetadata["executableDependencies"] = [],
) => ({
	slug,
	name: slug,
	runtimeImports: [],
	executableDependencies,
	requiredPluginConfigKeys,
	capabilities: [] as const,
	oauthConnectionFields: [],
	kind: "operation" as const,
	optionalPluginConfigKeys: [],
	entry: `backend/${slug}.sandbox.ts`,
});

const manifest = {
	workflows: [{ slug: "import", scriptSlug: "root" }],
	scripts: [
		{
			...script(
				"root",
				["common"],
				[
					{
						slug: "api",
						kind: "operation",
						selection: { key: "api", id: "collector", stage: "settings" },
					},
					{
						slug: "list",
						kind: "operation",
						selection: { key: "list", id: "collector", stage: "settings" },
					},
					{
						slug: "file",
						kind: "operation",
						selection: { key: "file", id: "collector", stage: "settings" },
					},
					{
						slug: "record",
						kind: "operation",
						selection: { key: "record", id: "provider", stage: "record" },
					},
				],
			),
			kind: "workflow" as const,
			capabilities: [] as const,
		},
		script("api", ["token"]),
		script("list", ["token"]),
		{ ...script("file", []), optionalPluginConfigKeys: ["defaulted"] },
		script("record", ["recordToken"]),
		script("catalog", ["catalogKey"]),
	],
};

const configKeys = (sourcePlan: SourcePlan, settings?: Readonly<Record<string, unknown>>) =>
	sourceRequirements({
		sourcePlan,
		kind: "workflow",
		operation: "import",
		executables: manifest,
		plan: settings && selectSourcePlan({ plan: sourcePlan, workflowSlug: "import" }, settings),
	}).configKeys;

it("terminates executable cycles and reports effects found within them", () => {
	const root = script("root", [], [{ slug: "child", kind: "operation" }]);
	const child = script("child", [], [{ slug: "root", kind: "operation" }]);
	const cycle = [root, child];
	expect(hasReachableExternalEffects({ workflows: [], scripts: cycle }, "root")).toBe(false);
	expect(
		hasReachableExternalEffects(
			{ workflows: [], scripts: [root, { ...child, capabilities: ["httpCall"] }] },
			"root",
		),
	).toBe(true);
});

it("treats unresolved dependency targets as invalid and skips only known kernel workflows", () => {
	for (const dependency of [
		{ kind: "operation", slug: "missing-script" },
		{ kind: "workflow", slug: "missing-workflow" },
	] as const) {
		expect(
			hasReachableExternalEffects(
				{ workflows: [], scripts: [script("root", [], [dependency])] },
				"root",
			),
		).toBeUndefined();
	}
	expect(
		hasReachableExternalEffects(
			{
				workflows: [],
				scripts: [
					script("root", [], [{ kind: "workflow", slug: KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW }]),
				],
			},
			"root",
		),
	).toBe(false);
});

it("selects API and file plans without source effects or record prerequisites", () => {
	const source = {
		workflowSlug: "import",
		plan: { selections: { collector: { field: "mode", cases: { api: "api", export: "file" } } } },
	};
	expect(selectSourcePlan(source, { mode: "export" })).toEqual({
		operation: "import",
		selection: { collector: "file" },
	});
	expect(configKeys(source.plan)).toEqual(["common"]);
	expect(configKeys(source.plan, { mode: "api" })).toEqual(["common", "token"]);
	expect(configKeys(source.plan, { mode: "export" })).toEqual(["common"]);
	expect(() => selectSourcePlan(source, { mode: "unsupported" })).toThrow(
		'Source plan selection "collector" has no case for "mode"',
	);
});

it("limits unconditional requirements to the source's declared alternatives", () => {
	expect(
		configKeys({
			selections: { collector: { field: "mode", cases: { user: "api", list: "list" } } },
		}),
	).toEqual(["common", "token"]);
});

it("requires what the providers of a source's every record read, whatever its settings", () => {
	const plan = {
		providers: ["catalog"],
		selections: { collector: { field: "mode", cases: { api: "api", export: "file" } } },
	};
	expect(configKeys(plan)).toEqual(["catalogKey", "common"]);
	expect(configKeys(plan, { mode: "export" })).toEqual(["catalogKey", "common"]);
});

const chosenIn = (slug: string, key: string) =>
	({ slug, kind: "operation", selection: { key, id: "collector", stage: "settings" } }) as const;

const keysForFixedChoice = (value: string) =>
	sourceRequirements({
		kind: "script",
		operation: "outer",
		sourcePlan: { selections: { collector: { value } } },
		executables: {
			workflows: [],
			scripts: [
				script("outer", [], [chosenIn("api", "api"), { slug: "inner", kind: "operation" }]),
				script("inner", [], [chosenIn("list", "list")]),
				script("api", ["apiKey"]),
				script("list", ["listKey"]),
			],
		},
	}).configKeys;

it("accepts a fixed choice that only a script further down declares", () => {
	expect(keysForFixedChoice("list")).toEqual(["listKey"]);
	expect(() => keysForFixedChoice("file")).toThrow("unsupported selection: collector");
});

it("validates integration plans against finite settings and linked executable choices", () => {
	const provider = {
		slug: "sync",
		scriptSlug: "root",
		lot: "sink" as const,
		name: { key: "test.sync" },
		description: { key: "test.sync" },
		plan: { selections: { collector: { field: "mode", cases: { api: "api", export: "file" } } } },
		settingsSchema: {
			fields: {
				mode: {
					description: "Mode",
					type: "enum" as const,
					label: { key: "test.mode" },
					choices: { kind: "static" as const, values: [{ value: "api" }, { value: "export" }] },
				},
			},
		},
	};
	const executable = {
		...manifest,
		importSources: [],
		integrationProviders: [provider],
		scripts: manifest.scripts.map((entry) =>
			Object.assign({}, entry, { kind: "operation" as const }),
		),
	};
	expect(hasValidExecutableDependencies(executable)).toBe(true);
	expect(
		hasValidExecutableDependencies({
			...executable,
			scripts: executable.scripts.map((entry) =>
				Object.assign({}, entry, { kind: "workflow" as const }),
			),
		}),
	).toBe(false);
	const booleanPlan = {
		selections: { collector: { field: "mode", cases: { true: "api", false: "file" } } },
	};
	expect(
		hasValidExecutableDependencies({
			...executable,
			integrationProviders: [
				{
					...provider,
					plan: booleanPlan,
					settingsSchema: {
						fields: { mode: { type: "boolean", description: "Mode", label: { key: "test.mode" } } },
					},
				},
			],
		}),
	).toBe(true);
	expect(selectSourcePlan({ plan: booleanPlan, workflowSlug: "root" }, { mode: false })).toEqual({
		operation: "root",
		selection: { collector: "file" },
	});
	for (const [kind, valid] of [
		["provider", true],
		["operation", false],
	] as const) {
		expect(
			hasValidExecutableDependencies({
				...executable,
				integrationProviders: [{ ...provider, plan: { ...provider.plan, providers: ["catalog"] } }],
				scripts: executable.scripts.map((entry) =>
					entry.slug === "catalog" ? Object.assign({}, entry, { kind }) : entry,
				),
			}),
		).toBe(valid);
	}
	const { plan: _plan, ...unplanned } = provider;
	expect(hasValidExecutableDependencies({ ...executable, integrationProviders: [unplanned] })).toBe(
		false,
	);
	expect(
		hasValidExecutableDependencies({
			...executable,
			integrationProviders: [
				{
					...provider,
					plan: { selections: { collector: { field: "mode", cases: { api: "api" } } } },
				},
			],
		}),
	).toBe(false);
	expect(
		hasValidExecutableDependencies({
			...executable,
			integrationProviders: [
				{ ...provider, plan: { selections: { collector: { value: "missing" } } } },
			],
		}),
	).toBe(false);
	expect(
		hasValidExecutableDependencies({
			...executable,
			integrationProviders: [
				{
					...provider,
					settingsSchema: {
						fields: { mode: { type: "string", description: "Mode", label: { key: "test.mode" } } },
					},
				},
			],
		}),
	).toBe(false);
});
