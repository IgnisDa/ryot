import type {
	ClientArtifactFileReference,
	ClientCompositionModuleReference,
	ClientPageCompositionIdentity,
	ClientPageCompositionManifest,
} from "@ryot-io/contract/modules/pages/schemas";
import {
	pluginPackageKey,
	type PluginPackageReference,
} from "@ryot-io/contract/modules/plugins/references";
import {
	type PluginClientArtifactFile,
	pluginExportSpecifier,
} from "@ryot-io/plugin-client-contract";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";

import { kernelRendererModule } from "./kernel-renderers";

export type CapturedClientPageComposition = {
	readonly identity: ClientPageCompositionIdentity;
	readonly runtimeEntries: Readonly<Record<string, string>>;
};

export const clientPageArtifactHashes = (identity: ClientPageCompositionIdentity) => [
	...new Set([
		identity.runtimeArtifactHash,
		...identity.contributors.map((contributor) =>
			contributor.kind === "plugin" ? contributor.clientArtifactHash : contributor.artifactHash,
		),
	]),
];

export type ArtifactDescription = {
	readonly files: ReadonlyArray<Omit<PluginClientArtifactFile, "contents">>;
};

const missing = (specifier: string) =>
	new Error(`Client composition export is missing: ${specifier}`);

export const composeClientPage = (input: {
	readonly identity: ClientPageCompositionIdentity;
	readonly runtimeEntries: Readonly<Record<string, string>>;
	readonly artifacts: ReadonlyMap<string, ArtifactDescription>;
}): ClientPageCompositionManifest => {
	const { identity, artifacts, runtimeEntries } = input;
	const file = (artifactHash: string, name: string): ClientArtifactFileReference => {
		if (!artifacts.get(artifactHash)?.files.some((candidate) => candidate.name === name)) {
			throw new Error(`Client artifact ${artifactHash} is missing ${name}`);
		}
		return { file: name, artifactHash };
	};
	const bootstrap = runtimeEntries["bootstrap"];
	if (!bootstrap) {
		throw new Error("Client runtime is missing its bootstrap entry");
	}
	const imports: Record<string, ClientArtifactFileReference> = {};
	for (const [specifier, path] of Object.entries(runtimeEntries).sort(([a], [b]) =>
		compareCodeUnits(a, b),
	)) {
		if (specifier !== "bootstrap") {
			imports[specifier] = file(identity.runtimeArtifactHash, path);
		}
	}
	const bindings = new Map<string, string>();
	const addImport = (
		specifier: string,
		reference: ClientArtifactFileReference,
		binding?: string,
	) => {
		if (specifier in imports) {
			throw new Error(`Client import map specifier collision: ${specifier}`);
		}
		imports[specifier] = reference;
		if (binding) {
			bindings.set(specifier, binding);
		}
	};
	for (const contributor of identity.contributors) {
		if (contributor.kind === "kernel-renderer") {
			const { binding, specifier } = kernelRendererModule(contributor.name);
			addImport(specifier, file(contributor.artifactHash, "module.js"), binding);
		} else {
			for (const declaration of contributor.exports) {
				addImport(
					pluginExportSpecifier(contributor, declaration.name),
					file(contributor.clientArtifactHash, "module.js"),
					declaration.name,
				);
			}
		}
	}
	const module = (reference: ClientCompositionModuleReference) => {
		if (bindings.get(reference.specifier) !== reference.binding) {
			throw missing(reference.specifier);
		}
		return reference;
	};
	const lookup = (specifier: string): ClientCompositionModuleReference => {
		const binding = bindings.get(specifier);
		if (!binding) {
			throw missing(specifier);
		}
		return { binding, specifier };
	};
	const stylesheets = (artifactClosure: ReadonlyArray<string>) =>
		artifactClosure.flatMap((hash) =>
			(artifacts.get(hash)?.files ?? [])
				.filter(({ contentType }) => contentType.startsWith("text/css"))
				.map(({ name }) => file(hash, name)),
		);
	const automaticRegistry = identity.automaticRegistry.map((registration) => ({
		layout: registration.layout,
		ownerPluginId: registration.ownerPluginId,
		module: lookup(registration.exportSpecifier),
		artifactClosure: registration.artifactClosure,
		entitySchemaSlug: registration.entitySchemaSlug,
		stylesheets: stylesheets(registration.artifactClosure),
	}));
	const descriptor: ClientPageCompositionManifest["descriptor"] =
		identity.application === "plugin-route"
			? {
					automaticRegistry,
					application: "plugin-route",
					routes: {
						...(identity.routes.home === undefined ? {} : { home: module(identity.routes.home) }),
						routes: identity.routes.routes.map(({ path, module: reference }) => ({
							path,
							module: module(reference),
						})),
						...(identity.routes.notFound ? { notFound: module(identity.routes.notFound) } : {}),
					},
				}
			: {
					automaticRegistry,
					application: "page",
					entry: module(identity.entry),
					analyticsSections: identity.analyticsSections.map((registration) => ({
						...registration,
						stylesheets: stylesheets(registration.artifactClosure),
						module: registration.module === null ? null : module(registration.module),
					})),
				};
	return {
		imports,
		identity,
		descriptor,
		bootstrap: file(identity.runtimeArtifactHash, bootstrap),
	};
};

export const clientPagePluginRevisions = (identity: ClientPageCompositionIdentity) =>
	Object.fromEntries(
		identity.contributors.flatMap((contributor) =>
			contributor.kind === "plugin" ? [[contributor.pluginId, contributor.revisionId]] : [],
		),
	);

/**
 * Package keys of `root` and every package it depends on, directly or not, among the packages
 * `dependencies` knows. An unknown package, the root included, adds nothing.
 */
export const pluginDependencyClosure = (
	root: PluginPackageReference,
	dependencies: (key: string) => null | Readonly<Record<string, PluginPackageReference>>,
) => {
	const closure = new Set<string>();
	const pending = [pluginPackageKey(root)];
	for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
		const declared = closure.has(key) ? null : dependencies(key);
		if (declared) {
			closure.add(key);
			pending.push(...Object.values(declared).map(pluginPackageKey));
		}
	}
	return closure;
};

/** The published package's closure among a captured composition's contributors. */
export const capturedPluginClosure = (
	identity: ClientPageCompositionIdentity,
	published: PluginPackageReference,
) => {
	const contributors = new Map<string, Readonly<Record<string, PluginPackageReference>>>(
		identity.contributors.flatMap((contributor) =>
			contributor.kind === "plugin"
				? [[pluginPackageKey(contributor), contributor.pluginDependencies] as const]
				: [],
		),
	);
	return pluginDependencyClosure(published, (key) => contributors.get(key) ?? null);
};
