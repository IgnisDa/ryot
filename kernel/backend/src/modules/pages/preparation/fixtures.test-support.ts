import type { ClientPageCompositionIdentity } from "@ryot-io/contract/modules/pages/schemas";
import { PluginId, PluginPackageId } from "@ryot-io/contract/schema/brands";
import { kernelPublicationRenderer } from "@ryot-io/kernel-renderers";
import {
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	pluginExportSpecifier,
} from "@ryot-io/plugin-client-contract";
import { Effect } from "effect";

import { type GraphPlugin, resolveClientPageGraph } from "./graph";

export const pageReference = {
	scope: "user" as const,
	packageId: PluginPackageId.make("test/page"),
};
export const presentationReference = {
	scope: "user" as const,
	packageId: PluginPackageId.make("test/presentation"),
};

export const identity = (): Extract<
	ClientPageCompositionIdentity,
	{ readonly application: "page" }
> => ({
	name: "Page",
	application: "page",
	analyticsSections: [],
	kernelAutomaticFallback: null,
	format: CLIENT_ARTIFACT_FORMAT,
	apiVersion: CLIENT_API_VERSION,
	runtimeArtifactHash: "a".repeat(64),
	compilerVersion: CLIENT_COMPILER_VERSION,
	bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION,
	eagerArtifactHashes: ["a".repeat(64), "b".repeat(64)],
	entry: { binding: "main", specifier: pluginExportSpecifier(pageReference, "main") },
	automaticRegistry: [
		{
			layout: "grid",
			entitySchemaSlug: "entity",
			ownerPluginId: "presentation-id",
			artifactClosure: ["c".repeat(64)],
			exportSpecifier: pluginExportSpecifier(presentationReference, "card"),
		},
	],
	contributors: [
		{
			kind: "plugin",
			...pageReference,
			contentHash: "source",
			pluginDependencies: {},
			revisionId: "page-revision",
			pluginId: PluginId.make("page-id"),
			clientArtifactHash: "b".repeat(64),
			exports: [
				{
					name: "main",
					kind: "page",
					entry: "client/main.tsx",
					settingsSchema: { fields: {} },
					automaticEntityPresentations: true,
				},
			],
		},
		{
			kind: "plugin",
			...presentationReference,
			contentHash: "source",
			pluginDependencies: {},
			clientArtifactHash: "c".repeat(64),
			revisionId: "presentation-revision",
			pluginId: PluginId.make("presentation-id"),
			exports: [
				{
					name: "card",
					kind: "presentation",
					entry: "client/card.tsx",
					automaticEntityPresentations: false,
				},
			],
		},
	],
});

export const descriptions = () =>
	new Map([
		[
			"b".repeat(64),
			{
				files: [
					{
						name: "module.js",
						contentType: "text/javascript",
						staticImports: ["@ryot-io/plugin-client-sdk"],
					},
					{ staticImports: [], name: "module.css", contentType: "text/css" },
				],
			},
		],
		[
			"a".repeat(64),
			{
				files: [
					{ staticImports: [], name: "bootstrap.js", contentType: "text/javascript" },
					{ name: "runtime.js", staticImports: ["shared.js"], contentType: "text/javascript" },
					{ name: "shared.js", staticImports: [], contentType: "text/javascript" },
					{ name: "unused.js", staticImports: [], contentType: "text/javascript" },
				],
			},
		],
		[
			"c".repeat(64),
			{
				files: [
					{ name: "module.js", staticImports: ["unused-sdk"], contentType: "text/javascript" },
					{ staticImports: [], name: "module.css", contentType: "text/css" },
					{ staticImports: [], name: "font.woff2", contentType: "font/woff2" },
					{ name: "icon.svg", staticImports: [], contentType: "image/svg+xml" },
					{ staticImports: [], name: "helper.wasm", contentType: "application/wasm" },
				],
			},
		],
	]);

export const publicationComposition = Effect.fn(function* (
	runtimeArtifactHash: string = "a".repeat(64),
	rendererArtifactHash: string = "b".repeat(64),
) {
	const graph = yield* resolveClientPageGraph({
		plugins: [],
		kernel: true,
		clientImports: [],
		runtimeArtifactHash,
		rendererArtifactHash,
		rendererName: kernelPublicationRenderer.name,
		sourceHash: kernelPublicationRenderer.sourceHash,
		definition: kernelPublicationRenderer.definition,
	});
	return { identity: graph.identity, runtimeEntries: { bootstrap: "bootstrap.js" } };
});

export const pluginRoutePublicationComposition = Effect.fn(function* (
	plugin: GraphPlugin,
	exportName: string,
	runtimeArtifactHash: string,
) {
	const graph = yield* resolveClientPageGraph({
		plugin,
		exportName,
		plugins: [],
		runtimeArtifactHash,
		application: "plugin-route",
	});
	return { identity: graph.identity, runtimeEntries: { bootstrap: "bootstrap.js" } };
});
