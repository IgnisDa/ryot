import type {
	ClientArtifactFileReference,
	ClientCompositionDocument,
	ClientPageCompositionManifest,
} from "@ryot-io/contract/modules/pages/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Effect } from "effect";

import { ClientArtifactGrantService } from "#modules/pages/bundles/grant-service";
import { ClientArtifactStore } from "#modules/pages/bundles/store";
import { buildPageBundleFileUrl } from "#modules/pages/bundles/url";

import type { ArtifactDescription } from "./composition";

type Descriptor = ClientPageCompositionManifest["descriptor"];
type Plan = Pick<ClientCompositionDocument, "preloads" | "stylesheets" | "modulepreloads">;

const lazyArtifactHashes = (descriptor: Descriptor) =>
	[
		...descriptor.automaticRegistry,
		...(descriptor.application === "page" ? (descriptor.sections?.registrations ?? []) : []),
	].flatMap(({ artifactClosure }) => artifactClosure);

const otherPreload = (type: string): Plan["preloads"][number]["as"] => {
	if (type.startsWith("font/")) {
		return "font";
	}
	if (type.startsWith("image/")) {
		return "image";
	}
	return "fetch";
};

const eagerRuntimeModules = (
	manifest: ClientPageCompositionManifest,
	artifacts: ReadonlyMap<string, ArtifactDescription>,
) => {
	const runtimeHash = manifest.bootstrap.artifactHash;
	const runtimeFiles = artifacts.get(runtimeHash)?.files ?? [];
	const dependencies = new Map(
		runtimeFiles.map(({ name, staticImports }) => [name, staticImports]),
	);
	const modules = new Set([manifest.bootstrap.file]);
	for (const hash of manifest.identity.eagerArtifactHashes) {
		if (hash === runtimeHash) {
			continue;
		}
		for (const file of artifacts.get(hash)?.files ?? []) {
			for (const specifier of file.staticImports) {
				const reference = manifest.imports[specifier];
				if (reference?.artifactHash === runtimeHash) {
					modules.add(reference.file);
				}
			}
		}
	}
	for (const name of modules) {
		for (const dependency of dependencies.get(name) ?? []) {
			if (dependencies.has(dependency)) {
				modules.add(dependency);
			}
		}
	}
	return modules;
};

export const planClientDocumentPreloads = (
	manifest: ClientPageCompositionManifest,
	artifacts: ReadonlyMap<string, ArtifactDescription>,
	access: ReadonlyMap<string, string>,
): Plan => {
	const eager = new Set(manifest.identity.eagerArtifactHashes);
	const lazy = new Set(lazyArtifactHashes(manifest.descriptor));
	const runtimeHash = manifest.bootstrap.artifactHash;
	const runtimeModules =
		access.get(runtimeHash) === "public" ? eagerRuntimeModules(manifest, artifacts) : undefined;
	const modulepreloads = new Set<string>();
	const stylesheets = new Set<string>();
	const preloads = new Map<string, Plan["preloads"][number]>();
	for (const hash of [...new Set([...eager, ...lazy])].sort()) {
		const key = access.get(hash);
		if (!key || (!eager.has(hash) && key === "public")) {
			continue;
		}
		const description = artifacts.get(hash);
		if (!description) {
			throw new Error(`Client artifact is missing: ${hash}`);
		}
		for (const { name, contentType } of description.files) {
			const url = buildPageBundleFileUrl(hash, key, name);
			if (/^(text|application)\/javascript(?:;|$)/.test(contentType)) {
				if (hash !== runtimeHash || runtimeModules === undefined || runtimeModules.has(name)) {
					modulepreloads.add(url);
				}
			} else if (contentType.startsWith("text/css")) {
				stylesheets.add(url);
			} else if (key !== "public") {
				const as = otherPreload(contentType);
				preloads.set(url, { as, href: url, type: contentType });
			}
		}
	}
	return {
		stylesheets: [...stylesheets].sort(),
		modulepreloads: [...modulepreloads].sort(),
		preloads: [...preloads.values()].sort((a, b) => compareCodeUnits(a.href, b.href)),
	};
};

const clientDocumentDescriptor = (
	descriptor: Descriptor,
	url: (reference: ClientArtifactFileReference) => string,
): ClientCompositionDocument["descriptor"] => {
	const stylesheets = (references: ReadonlyArray<ClientArtifactFileReference>) => [
		...new Set(references.map(url)),
	];
	const automaticRegistry = descriptor.automaticRegistry.map(
		({ stylesheets: files, artifactClosure: _closure, ...registration }) => ({
			...registration,
			stylesheets: stylesheets(files),
		}),
	);
	return descriptor.application === "plugin-route"
		? { ...descriptor, automaticRegistry }
		: {
				...descriptor,
				automaticRegistry,
				sections:
					descriptor.sections === null
						? null
						: {
								slot: descriptor.sections.slot,
								registrations: descriptor.sections.registrations.map(
									({
										sortOrder: _order,
										stylesheets: files,
										artifactClosure: _closure,
										...section
									}) => ({ ...section, stylesheets: stylesheets(files) }),
								),
							},
			};
};

export const renderClientDocument = (
	manifest: ClientPageCompositionManifest,
	artifacts: ReadonlyMap<string, ArtifactDescription>,
	access: ReadonlyMap<string, string>,
	compositionHash: string,
): ClientCompositionDocument => {
	const url = ({ file, artifactHash }: ClientArtifactFileReference) => {
		const key = access.get(artifactHash);
		if (!key || !artifacts.get(artifactHash)?.files.some(({ name }) => name === file)) {
			throw new Error(`Client document file is missing: ${artifactHash}/${file}`);
		}
		return buildPageBundleFileUrl(artifactHash, key, file);
	};
	const imports = Object.fromEntries(
		Object.entries(manifest.imports).map(([specifier, reference]) => [specifier, url(reference)]),
	);
	const { format, apiVersion, bridgeVersion, compilerVersion } = manifest.identity;
	return {
		...planClientDocumentPreloads(manifest, artifacts, access),
		importMap: { imports },
		title: manifest.identity.name,
		bootstrap: url(manifest.bootstrap),
		descriptor: clientDocumentDescriptor(manifest.descriptor, url),
		metadata: { format, apiVersion, bridgeVersion, compilerVersion, hash: compositionHash },
	};
};

const generateClientDocumentWithAccess = Effect.fnUntraced(function* <E, R>(
	compositionHash: string,
	manifest: ClientPageCompositionManifest,
	privateAccess: (hash: string) => Effect.Effect<string, E, R>,
) {
	const store = yield* ClientArtifactStore;
	const hashes = new Set([
		manifest.bootstrap.artifactHash,
		...Object.values(manifest.imports).map(({ artifactHash }) => artifactHash),
		...manifest.identity.eagerArtifactHashes,
		...lazyArtifactHashes(manifest.descriptor),
	]);
	const artifacts = new Map<string, ArtifactDescription>();
	const access = new Map<string, string>();
	for (const hash of [...hashes].sort()) {
		const description = yield* store.describe(hash);
		if (!description) {
			return yield* Effect.die(new Error(`Client composition artifact is missing: ${hash}`));
		}
		artifacts.set(hash, description);
		access.set(hash, store.isPublic(hash) ? "public" : yield* privateAccess(hash));
	}
	return yield* Effect.sync(() =>
		renderClientDocument(manifest, artifacts, access, compositionHash),
	);
});

export const generateClientDocument = Effect.fn("Pages.generateDocument")(function* (
	userId: UserId,
	compositionHash: string,
	manifest: ClientPageCompositionManifest,
) {
	const grants = yield* ClientArtifactGrantService;
	return yield* generateClientDocumentWithAccess(compositionHash, manifest, (hash) =>
		Effect.map(grants.issue(userId, hash), ({ token }) => token),
	);
});
