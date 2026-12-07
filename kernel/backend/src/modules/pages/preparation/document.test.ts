import { expect } from "bun:test";

import { UserId } from "@ryot-app/contract/schema/brands";
import { assert } from "@ryot-app/testing/assert";
import { arrayContaining } from "@ryot-app/testing/matchers";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { it, layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Layer, Ref } from "effect";

import { ClientArtifactGrantService } from "#modules/pages/bundles/grant-service";
import { ClientArtifactStore } from "#modules/pages/bundles/store";

import { composeClientPage } from "./composition";
import {
	generateClientDocument,
	planClientDocumentPreloads,
	renderClientDocument,
} from "./document";
import { descriptions, identity } from "./fixtures.test-support";

const manifest = () =>
	composeClientPage({
		identity: identity(),
		artifacts: descriptions(),
		runtimeEntries: {
			bootstrap: "bootstrap.js",
			"unused-sdk": "unused.js",
			"@ryot-app/plugin-client-sdk": "runtime.js",
		},
	});
const access = (privateHashes: readonly string[]) =>
	new Map(
		[...descriptions().keys()].map((hash) => [
			hash,
			privateHashes.includes(hash) ? "x".repeat(43) : "public",
		]),
	);

it("preloads the bootstrap and reachable runtime modules while leaving lazy code unfetched", () => {
	const document = renderClientDocument(manifest(), descriptions(), access([]), "composition-hash");
	expect(document.bootstrap).toBe(`/api/page-bundles/${"a".repeat(64)}/public/bootstrap.js`);
	expect(Object.values(document.importMap.imports)).toContain(
		`/api/page-bundles/${"a".repeat(64)}/public/runtime.js`,
	);
	expect(document.metadata.hash).toBe("composition-hash");
	expect(document.modulepreloads).toEqual([
		`/api/page-bundles/${"a".repeat(64)}/public/bootstrap.js`,
		`/api/page-bundles/${"a".repeat(64)}/public/runtime.js`,
		`/api/page-bundles/${"a".repeat(64)}/public/shared.js`,
		`/api/page-bundles/${"b".repeat(64)}/public/module.js`,
	]);
	expect(document.importMap.imports["unused-sdk"]).toBe(
		`/api/page-bundles/${"a".repeat(64)}/public/unused.js`,
	);
	expect(document.stylesheets).not.toContain(
		`/api/page-bundles/${"c".repeat(64)}/public/module.css`,
	);
	expect(document.descriptor.automaticRegistry[0]?.stylesheets).toEqual([
		`/api/page-bundles/${"c".repeat(64)}/public/module.css`,
	]);
	expect(document.descriptor.automaticRegistry[0]).not.toHaveProperty("artifactClosure");
	expect(renderClientDocument(manifest(), descriptions(), access([]), "composition-hash")).toEqual(
		document,
	);
});

it("warms unused modules when the runtime itself uses an expiring capability", () => {
	const runtimeHash = "a".repeat(64);
	const plan = planClientDocumentPreloads(manifest(), descriptions(), access([runtimeHash]));
	expect(plan.modulepreloads).toContain(
		`/api/page-bundles/${runtimeHash}/${"x".repeat(43)}/unused.js`,
	);
});

it("warms every supported file of an authorized lazy artifact without importing its module", () => {
	const plan = planClientDocumentPreloads(manifest(), descriptions(), access(["c".repeat(64)]));
	const prefix = `/api/page-bundles/${"c".repeat(64)}/${"x".repeat(43)}/`;
	expect(plan.modulepreloads).toContain(`${prefix}module.js`);
	expect(plan.stylesheets).toContain(`${prefix}module.css`);
	expect(plan.preloads).toEqual<unknown>(
		arrayContaining([
			{ as: "font", type: "font/woff2", href: `${prefix}font.woff2` },
			{ as: "image", type: "image/svg+xml", href: `${prefix}icon.svg` },
			{ as: "fetch", type: "application/wasm", href: `${prefix}helper.wasm` },
		]),
	);
	expect(
		renderClientDocument(manifest(), descriptions(), access(["c".repeat(64)]), "composition-hash")
			.modulepreloads,
	).toContain(`${prefix}module.js`);
});

it("warms a private dependency of a public lazy presentation without preloading the public owner", () => {
	const dependencyHash = "d".repeat(64);
	const artifacts = descriptions();
	artifacts.set(dependencyHash, {
		files: [
			{ name: "module.js", staticImports: [], contentType: "text/javascript" },
			{ staticImports: [], name: "module.css", contentType: "text/css" },
		],
	});
	const original = identity();
	const registration = original.automaticRegistry[0];
	if (!registration) {
		throw new Error("Missing presentation registration");
	}
	const mixed = composeClientPage({
		artifacts,
		runtimeEntries: { sdk: "runtime.js", bootstrap: "bootstrap.js" },
		identity: {
			...original,
			automaticRegistry: [{ ...registration, artifactClosure: ["c".repeat(64), dependencyHash] }],
		},
	});
	const modes = access([dependencyHash]);
	modes.set(dependencyHash, "x".repeat(43));
	const plan = planClientDocumentPreloads(mixed, artifacts, modes);
	expect(plan.modulepreloads).toContain(
		`/api/page-bundles/${dependencyHash}/${"x".repeat(43)}/module.js`,
	);
	expect(plan.stylesheets).toContain(
		`/api/page-bundles/${dependencyHash}/${"x".repeat(43)}/module.css`,
	);
	expect(plan.modulepreloads).not.toContain(`/api/page-bundles/${"c".repeat(64)}/public/module.js`);
	expect(plan.stylesheets).not.toContain(`/api/page-bundles/${"c".repeat(64)}/public/module.css`);
});

it("deduplicates eager and multi-presentation artifact preloads", () => {
	const original = identity();
	const registration = original.automaticRegistry[0];
	if (!registration) {
		throw new Error("Missing presentation registration");
	}
	const shared = composeClientPage({
		artifacts: descriptions(),
		runtimeEntries: { sdk: "runtime.js", bootstrap: "bootstrap.js" },
		identity: {
			...original,
			automaticRegistry: [
				{ ...registration, artifactClosure: ["b".repeat(64), "c".repeat(64)] },
				{
					...registration,
					entitySchemaSlug: "other",
					artifactClosure: ["b".repeat(64), "c".repeat(64)],
				},
			],
		},
	});
	const plan = planClientDocumentPreloads(
		shared,
		descriptions(),
		access(["b".repeat(64), "c".repeat(64)]),
	);
	expect(plan.modulepreloads.filter((url) => url.endsWith("/module.js"))).toHaveLength(2);
	expect(plan.stylesheets.filter((url) => url.endsWith("/module.css"))).toHaveLength(2);
});

class RecordedArtifactGrants extends Context.Service<
	RecordedArtifactGrants,
	{ readonly issued: Effect.Effect<ReadonlyArray<string>> }
>()("@ryot-app/kernel-backend/modules/pages/preparation/document.test/RecordedArtifactGrants") {}

const documentDependenciesLayer = Layer.effectContext(
	Effect.gen(function* () {
		const issued = yield* Ref.make<ReadonlyArray<string>>([]);
		const description = descriptions();
		return Context.make(
			ClientArtifactStore,
			ClientArtifactStore.of({
				retain: () => Effect.die("unused"),
				findFile: () => Effect.succeed(null),
				isPublic: (hash) => hash === "a".repeat(64),
				exists: (hash) => Effect.succeed(description.has(hash)),
				describe: (hash) => {
					if (!description.has(hash)) {
						return Effect.succeed(null);
					}
					const artifactDescription = description.get(hash);
					assert(artifactDescription);
					return Effect.succeed({
						...artifactDescription,
						hash,
						format: 1,
						imports: [],
						apiVersion: 1,
						packageId: null,
						bridgeVersion: 1,
						compilerVersion: 1,
						clientDeclarationHash: null,
					});
				},
			}),
		).pipe(
			Context.add(
				ClientArtifactGrantService,
				ClientArtifactGrantService.of({
					resolve: () => Effect.succeed(null),
					issue: (_user, hash) =>
						Ref.update(issued, (all) => [...all, hash]).pipe(
							Effect.as({
								grantId: "id",
								token: "x".repeat(43),
								expiresAt: "2026-01-01T00:00:00Z",
							}),
						),
				}),
			),
			Context.add(RecordedArtifactGrants, { issued: Ref.get(issued) }),
		);
	}),
);

layer(documentDependenciesLayer)((test) => {
	test.effect(
		"issues one capability per distinct private artifact and reuses its URL across specifiers",
		() => {
			const base = manifest();
			const pageManifest = {
				...base,
				imports: {
					...base.imports,
					"@ryot-app/plugins/page/alias": { file: "module.js", artifactHash: "b".repeat(64) },
				},
			};
			return Effect.gen(function* () {
				const document = yield* generateClientDocument(
					UserId.make("user-1"),
					"composition-hash",
					pageManifest,
				);
				expect(yield* (yield* RecordedArtifactGrants).issued).toEqual([
					"b".repeat(64),
					"c".repeat(64),
				]);
				expect(document.bootstrap).toBe(`/api/page-bundles/${"a".repeat(64)}/public/bootstrap.js`);
				expect(document.importMap.imports["@ryot-app/plugins/page/alias"]).toBe(
					`/api/page-bundles/${"b".repeat(64)}/${"x".repeat(43)}/module.js`,
				);
			});
		},
		testTimeout,
	);
});
