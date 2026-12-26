import { Schema } from "effect";

import { strictStruct } from "../../schema/utils";
import type { IngestionPlan } from "../imports/ingestion";
import type { SandboxSourceExecutionMetadata } from "./execution-metadata";
import type { PluginImportSource } from "./manifest/import-sources";
import type { PluginIntegrationProvider } from "./manifest/integrations";
import type { PluginScript, PluginWorkflow } from "./manifest/scripts";

type ExecutableManifest = {
	readonly scripts: ReadonlyArray<PluginScript>;
	readonly workflows: ReadonlyArray<PluginWorkflow>;
	readonly importSources: ReadonlyArray<PluginImportSource>;
	readonly integrationProviders: ReadonlyArray<PluginIntegrationProvider>;
};

const name = Schema.String.pipe(Schema.check(Schema.isMinLength(1)));

export const KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW = "kernel:process-import-chunks";
export const KERNEL_ENTITY_IMPORT_WORKFLOW = "kernel:entity-import";
export const KERNEL_PROVIDER_ENTITY_POPULATION_WORKFLOW = "kernel:provider-entity-population";

export const kernelWorkflowTargets = [
	KERNEL_PROCESS_IMPORT_CHUNKS_WORKFLOW,
	KERNEL_ENTITY_IMPORT_WORKFLOW,
	KERNEL_PROVIDER_ENTITY_POPULATION_WORKFLOW,
];

const SourcePlanSelection = Schema.Union([
	strictStruct({ value: name }),
	strictStruct({ field: name, cases: Schema.Record(name, name) }),
]);

export const SourcePlan = strictStruct({
	/** The providers every record of the source needs, whose configuration the source then needs too. */
	providers: Schema.optional(Schema.Array(name)),
	selections: Schema.Record(name, SourcePlanSelection),
});

export type SourcePlan = Schema.Schema.Type<typeof SourcePlan>;

export const selectSourcePlan = (
	source: { readonly workflowSlug: string; readonly plan?: undefined | SourcePlan },
	settings: Readonly<Record<string, unknown>>,
): IngestionPlan => ({
	operation: source.workflowSlug,
	selection: Object.fromEntries(
		Object.entries(source.plan?.selections ?? {}).map(([id, selection]) => {
			if ("value" in selection) {
				return [id, selection.value];
			}
			const value = settings[selection.field];
			const selector =
				typeof value === "string" || typeof value === "boolean" ? String(value) : undefined;
			const key =
				selector !== undefined && Object.hasOwn(selection.cases, selector)
					? selection.cases[selector]
					: undefined;
			if (key === undefined) {
				throw new Error(`Source plan selection "${id}" has no case for "${selection.field}"`);
			}
			return [id, key];
		}),
	),
});

export const hasReachableExternalEffects = (
	manifest: Pick<ExecutableManifest, "scripts" | "workflows">,
	rootSlug: string,
): boolean | undefined => {
	const scripts = new Map(manifest.scripts.map((script) => [script.slug, script]));
	const workflows = new Map(
		manifest.workflows.map((workflow) => [workflow.slug, workflow.scriptSlug]),
	);
	const dependencyCount = manifest.scripts.reduce(
		(count, script) => count + script.executableDependencies.length,
		0,
	);
	const traversalLimit = manifest.scripts.length + dependencyCount;
	const pending = [rootSlug];
	const visited = new Set<string>();
	let traversalCount = 0;
	let hasExternalEffect = false;

	while (pending.length > 0) {
		const slug = pending.pop();
		if (slug === undefined || visited.has(slug)) {
			continue;
		}
		if (traversalCount >= traversalLimit) {
			return undefined;
		}
		traversalCount += 1;
		const script = scripts.get(slug);
		if (!script) {
			return undefined;
		}
		visited.add(slug);
		hasExternalEffect ||= script.capabilities.some((capability) => capability === "httpCall");

		for (const dependency of script.executableDependencies) {
			if (traversalCount >= traversalLimit) {
				return undefined;
			}
			traversalCount += 1;
			if (dependency.kind === "operation") {
				if (scripts.get(dependency.slug)?.kind !== "operation") {
					return undefined;
				}
				pending.push(dependency.slug);
				continue;
			}
			if (kernelWorkflowTargets.includes(dependency.slug)) {
				// Kernel workflows own their durable retry guarantees.
				continue;
			}
			const workflowScriptSlug = workflows.get(dependency.slug);
			if (workflowScriptSlug === undefined) {
				return undefined;
			}
			if (scripts.get(workflowScriptSlug)?.kind !== "workflow") {
				return undefined;
			}
			pending.push(workflowScriptSlug);
		}
	}

	return hasExternalEffect;
};

type SourceExecutables = {
	readonly workflows: ReadonlyArray<Pick<PluginWorkflow, "slug" | "scriptSlug">>;
	readonly scripts: ReadonlyArray<{ readonly slug: string } & SandboxSourceExecutionMetadata>;
};

/** The selections a plan fixes whatever the settings are. */
const fixedSelections = (plan: undefined | SourcePlan): IngestionPlan["selection"] =>
	Object.fromEntries(
		Object.entries(plan?.selections ?? {}).flatMap(([id, selection]) =>
			"value" in selection ? [[id, selection.value]] : [],
		),
	);

/**
 * The plugin configuration and OAuth connections a source always reads. Without a selected plan, only
 * what every choice of the settings reads counts. What only some records read never counts.
 */
export const sourceRequirements = (input: {
	readonly operation: string;
	readonly kind: "script" | "workflow";
	readonly executables: SourceExecutables;
	readonly sourcePlan?: undefined | SourcePlan;
	readonly plan?: null | undefined | IngestionPlan;
}): { readonly configKeys: string[]; readonly connectionFields: string[] } => {
	const plan = input.plan ?? null;
	const selections = plan?.selection ?? fixedSelections(input.sourcePlan);
	const scripts = new Map(input.executables.scripts.map((script) => [script.slug, script]));
	const workflows = new Map(
		input.executables.workflows.map((workflow) => [workflow.slug, workflow.scriptSlug]),
	);
	const choices = new Map<string, Set<string>>();
	const visit = (
		kind: "script" | "workflow",
		operation: string,
		path: ReadonlySet<string>,
	): Set<string> => {
		if (kind === "workflow" && kernelWorkflowTargets.includes(operation)) {
			return new Set();
		}
		const slug = kind === "workflow" ? workflows.get(operation) : operation;
		const script = slug === undefined ? undefined : scripts.get(slug);
		if (!script) {
			throw new Error(`Ingestion operation is unavailable: ${operation}`);
		}
		if (path.has(script.slug)) {
			return new Set();
		}
		const facts = new Set([
			...script.requiredPluginConfigKeys.map((key) => `config:${key}`),
			...script.oauthConnectionFields.map((field) => `connection:${field}`),
		]);
		const alternatives = new Map<string, Map<string, Set<string>>>();
		const nextPath = new Set([...path, script.slug]);
		for (const dependency of script.executableDependencies) {
			if (dependency.selection?.stage !== "settings") {
				continue;
			}
			const keys = choices.get(dependency.selection.id) ?? new Set<string>();
			keys.add(dependency.selection.key);
			choices.set(dependency.selection.id, keys);
		}
		for (const dependency of script.executableDependencies) {
			const selection = dependency.selection;
			if (selection?.stage === "record") {
				continue;
			}
			const declared = selection && input.sourcePlan?.selections[selection.id];
			if (
				selection &&
				declared &&
				"cases" in declared &&
				!Object.values(declared.cases).includes(selection.key)
			) {
				continue;
			}
			if (
				selection &&
				selections[selection.id] !== undefined &&
				selections[selection.id] !== selection.key
			) {
				continue;
			}
			const branch = visit(
				dependency.kind === "workflow" ? "workflow" : "script",
				dependency.slug,
				nextPath,
			);
			if (!selection || selections[selection.id] !== undefined) {
				for (const fact of branch) {
					facts.add(fact);
				}
			} else {
				if (plan) {
					throw new Error(`Ingestion plan is missing selection: ${selection.id}`);
				}
				const group = alternatives.get(selection.id) ?? new Map<string, Set<string>>();
				const combined = group.get(selection.key) ?? new Set<string>();
				for (const fact of branch) {
					combined.add(fact);
				}
				group.set(selection.key, combined);
				alternatives.set(selection.id, group);
			}
		}
		for (const group of alternatives.values()) {
			const branches = [...group.values()];
			for (const fact of branches[0] ?? []) {
				if (branches.every((branch) => branch.has(fact))) {
					facts.add(fact);
				}
			}
		}
		return facts;
	};
	const facts = visit(input.kind, input.operation, new Set());
	for (const provider of input.sourcePlan?.providers ?? []) {
		for (const fact of visit("script", provider, new Set())) {
			facts.add(fact);
		}
	}
	for (const [id, keys] of choices) {
		const key = selections[id];
		if (key !== undefined && (typeof key !== "string" || !keys.has(key))) {
			throw new Error(`Ingestion plan has an unsupported selection: ${id}`);
		}
	}
	const named = (prefix: string) =>
		[...facts]
			.flatMap((fact) => (fact.startsWith(prefix) ? [fact.slice(prefix.length)] : []))
			.sort();
	return { configKeys: named("config:"), connectionFields: named("connection:") };
};

export const hasValidExecutableDependencies = (manifest: ExecutableManifest): boolean => {
	const scripts = new Map(manifest.scripts.map((script) => [script.slug, script]));
	const workflows = new Map(
		manifest.workflows.map((workflow) => [workflow.slug, workflow.scriptSlug]),
	);
	for (const script of manifest.scripts) {
		for (const dependency of script.executableDependencies) {
			if (dependency.kind === "operation") {
				if (scripts.get(dependency.slug)?.kind !== "operation") {
					return false;
				}
			} else if (
				!workflows.has(dependency.slug) &&
				!kernelWorkflowTargets.includes(dependency.slug)
			) {
				return false;
			}
		}
	}
	const sources = [
		...manifest.importSources.map((source) => ({
			...source,
			settingsSchema: source.inputSchema,
			root: workflows.get(source.workflowSlug),
		})),
		...manifest.integrationProviders.flatMap((provider) =>
			provider.lot === "push" ? [] : [{ ...provider, root: provider.scriptSlug }],
		),
	];
	for (const source of sources) {
		if (source.plan?.providers?.some((slug) => scripts.get(slug)?.kind !== "provider")) {
			return false;
		}
		const pending = [source.root];
		const visited = new Set<string>();
		const choices = new Map<string, Set<string>>();
		while (pending.length) {
			const slug = pending.pop();
			if (!slug || visited.has(slug)) {
				continue;
			}
			visited.add(slug);
			for (const dependency of scripts.get(slug)?.executableDependencies ?? []) {
				if (dependency.selection?.stage === "record") {
					continue;
				}
				if (dependency.selection) {
					const keys = choices.get(dependency.selection.id) ?? new Set<string>();
					keys.add(dependency.selection.key);
					choices.set(dependency.selection.id, keys);
				}
				pending.push(
					dependency.kind === "operation" ? dependency.slug : workflows.get(dependency.slug),
				);
			}
		}
		for (const id of choices.keys()) {
			if (!Object.hasOwn(source.plan?.selections ?? {}, id)) {
				return false;
			}
		}
		for (const [id, selection] of Object.entries(source.plan?.selections ?? {})) {
			const keys = choices.get(id);
			const selected = "value" in selection ? [selection.value] : Object.values(selection.cases);
			if (!keys || selected.some((key) => !keys.has(key))) {
				return false;
			}
			if ("field" in selection) {
				const field = source.settingsSchema.fields[selection.field];
				let values: undefined | ReadonlyArray<string>;
				if (field?.type === "enum" && field.choices.kind === "static") {
					values = field.choices.values.map(({ value }) => value);
				}
				if (field?.type === "boolean") {
					values = ["true", "false"];
				}
				if (
					!values ||
					values.length === 0 ||
					Object.keys(selection.cases).length !== values.length ||
					values.some((value) => !Object.hasOwn(selection.cases, value))
				) {
					return false;
				}
			}
		}
	}
	return true;
};
