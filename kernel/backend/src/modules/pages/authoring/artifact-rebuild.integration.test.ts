import { expect } from "bun:test";

import { CompilerWorkerUnavailable } from "@ryot-io/compiler-worker/pool";
import type { PageDefinition } from "@ryot-io/contract/modules/pages/schemas";
import type { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import { SavedViewId, UserId } from "@ryot-io/contract/schema/brands";
import { clientPluginCompilationFailure } from "@ryot-io/plugin-client-compiler/diagnostics";
import {
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	clientArtifactFile,
	clientRuntimeArtifactMetadata,
	pageClientArtifactMetadata,
	pageDeclarationHash,
} from "@ryot-io/plugin-client-contract";
import { assert } from "@ryot-io/testing/assert";
import { partialFake } from "@ryot-io/testing/fakes";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Deferred, Effect, Fiber, Layer, Ref } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { ClientArtifactGrantService } from "#modules/pages/bundles/grant-service";
import { ImageClientArtifacts } from "#modules/pages/bundles/image-artifacts";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
import { ClientArtifactStore } from "#modules/pages/bundles/store";
import { ClientPluginCompiler } from "#modules/pages/compiler";
import { ClientPageCompositionService } from "#modules/pages/preparation/composition-service";
import { PagesRepository } from "#modules/pages/preparation/repository";
import { PagesService } from "#modules/pages/preparation/service";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { PageAuthoringRepository } from "./repository";
import { PageAuthoringService } from "./service";

const owner = UserId.make("rebuild-owner");
const encoder = new TextEncoder();
const moduleFile = (source: string) =>
	clientArtifactFile({
		path: "module.js",
		bytes: encoder.encode(source),
		contentType: "text/javascript; charset=utf-8",
	});
const runtimeFiles = [
	clientArtifactFile({
		path: "bootstrap.js",
		bytes: encoder.encode("bootstrap"),
		contentType: "text/javascript; charset=utf-8",
	}),
];
const runtime = { ...clientRuntimeArtifactMetadata("runtime", runtimeFiles), files: runtimeFiles };
const pageDefinition = (source: string): PageDefinition => ({
	pluginDependencies: {},
	queries: { queries: {} },
	entry: "client/page.tsx",
	files: [{ path: "client/page.tsx", content: Buffer.from(source).toString("base64") }],
});
const updatedAt = new Date("2026-01-01T00:00:00.000Z");
const importsArtifact = (
	document: { readonly importMap: { readonly imports: Readonly<Record<string, string>> } },
	hash: null | string,
) => Object.values(document.importMap.imports).some((url) => url.includes(`/${hash}/`));
const sourceOf = (definition: PageDefinition) =>
	Buffer.from(definition.files[0]?.content ?? "", "base64").toString();

const compiled = Ref.makeUnsafe<ReadonlyArray<string>>([]);
const compileGate = Ref.makeUnsafe<Effect.Effect<void>>(Effect.void);
const compiler = Layer.succeed(
	ClientPluginCompiler,
	ClientPluginCompiler.of({
		compile: (input) =>
			Effect.gen(function* () {
				const source = new TextDecoder().decode(input.files["client/page.tsx"]);
				yield* Ref.update(compiled, (sources) => [...sources, source]);
				yield* yield* Ref.get(compileGate);
				if (source.includes("unavailable")) {
					return yield* new CompilerWorkerUnavailable({ message: "Compiler worker exited" });
				}
				if (source.includes("broken")) {
					return yield* clientPluginCompilationFailure([]);
				}
				const file = moduleFile(`rebuilt ${source}`);
				return {
					...pageClientArtifactMetadata(input.name, [file], {
						imports: [],
						pageDeclarationHash: input.pageDeclarationHash,
					}),
					files: [file],
				};
			}),
	}),
);

const accessKey = "g".repeat(43);
const savedViewReference = (pageId: string): SavedViewReference => ({
	kind: "custom",
	savedViewId: SavedViewId.make(`view-${pageId}`),
});
const pagesDependencies = ClientPageCompositionService.layer.pipe(
	Layer.provideMerge(Layer.mergeAll(ClientArtifactStore.layer, PagesRepository.layer)),
	Layer.provideMerge(
		Layer.mergeAll(
			ClientArtifactsRepository.layer,
			PageAuthoringRepository.layer,
			Layer.succeed(
				ImageClientArtifacts,
				ImageClientArtifacts.of({
					renderers: new Map(),
					publicArtifactHashes: new Set([runtime.hash]),
					imageArtifactsByHash: new Map([[runtime.hash, runtime]]),
					runtime: { artifact: runtime, entries: { bootstrap: "bootstrap.js" } },
				}),
			),
		),
	),
);
const services = Layer.mergeAll(PageAuthoringService.layer, PagesService.layer).pipe(
	Layer.provideMerge(
		Layer.mergeAll(
			pagesDependencies,
			compiler,
			DefinitionCatalog.layer,
			entitlementsLayer(Effect.succeed(["pro"])),
			Layer.succeed(
				EntitiesRepository,
				EntitiesRepository.of(partialFake<EntitiesRepository["Service"]>({})),
			),
			Layer.succeed(
				PluginRuntimeResolver,
				PluginRuntimeResolver.of(
					partialFake<PluginRuntimeResolver["Service"]>({
						listPluginsAvailableToUser: () => Effect.succeed([]),
					}),
				),
			),
			Layer.succeed(
				SavedViewsRepository,
				SavedViewsRepository.of(
					partialFake<SavedViewsRepository["Service"]>({
						findByReference: (_userId: UserId, reference: { readonly savedViewId: string }) =>
							Effect.succeed({
								revision: 1,
								settings: {},
								icon: "page",
								name: "Page",
								dataSources: null,
								id: reference.savedViewId,
								renderer: { kind: "page", pageId: reference.savedViewId.replace("view-", "") },
							}),
					}),
				),
			),
			Layer.succeed(
				ClientArtifactGrantService,
				ClientArtifactGrantService.of({
					resolve: () => Effect.succeed(null),
					issue: () =>
						Effect.succeed({
							grantId: "grant",
							token: accessKey,
							expiresAt: "2099-01-01T00:00:00.000Z",
						}),
				}),
			),
		),
	),
	Layer.provide(DefinitionRepository.layer),
);
const database = services.pipe(
	Layer.provideMerge(
		Layer.effectDiscard(
			Effect.flatMap(DatabaseSession, (session) =>
				session.run((db) =>
					db.insert(tables.user).values({ id: owner, name: "Owner", email: "owner@test.local" }),
				),
			),
		).pipe(Layer.provideMerge(isolatedDatabaseLayer("page_artifact_rebuild"))),
	),
	Layer.provide(makeAppConfigLayer()),
);

const staleArtifact = (definition: PageDefinition) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const hash = sha256Hex(`stale ${sourceOf(definition)}`);
		yield* session.run((db) =>
			db
				.insert(tables.clientArtifact)
				.values({
					hash,
					format: 1,
					apiVersion: 1,
					compilerVersion: CLIENT_COMPILER_VERSION - 1,
					bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION - 1,
					pageDeclarationHash: pageDeclarationHash(definition),
				}),
		);
		yield* session.run((db) =>
			db
				.insert(tables.clientArtifactFile)
				.values({
					name: "module.js",
					artifactHash: hash,
					contentType: "text/javascript; charset=utf-8",
					contents: Buffer.from(`stale ${sourceOf(definition)}`),
				}),
		);
		return hash;
	});

const seedPage = (
	id: string,
	published: PageDefinition,
	draft: PageDefinition = published,
	draftArtifactHash?: string,
) =>
	Effect.gen(function* () {
		const session = yield* DatabaseSession;
		const publishedArtifactHash = yield* staleArtifact(published);
		yield* session.run((db) =>
			db
				.insert(tables.page)
				.values({
					id,
					slug: id,
					name: id,
					updatedAt,
					userId: owner,
					origin: "user",
					draftRevision: 2,
					publishedRevision: 2,
					publishedArtifactHash,
					draftDefinition: draft,
					draftCompiledRevision: 2,
					publishedDefinition: published,
					draftDefinitionHash: `definition-${sourceOf(draft)}`,
					publishedDefinitionHash: `definition-${sourceOf(published)}`,
					draftArtifactHash: draftArtifactHash ?? publishedArtifactHash,
				}),
		);
		return { publishedArtifactHash };
	});

const findPage = (id: string) =>
	Effect.gen(function* () {
		const row = yield* (yield* PageAuthoringRepository).find(owner, id);
		assert(row, "page exists");
		return row;
	});

const isCurrent = (hash: null | string) =>
	Effect.gen(function* () {
		assert(hash, "artifact hash exists");
		const stored = yield* (yield* ClientArtifactsRepository).describe(hash);
		assert(stored, "artifact exists");
		return (
			stored.format === CLIENT_ARTIFACT_FORMAT &&
			stored.apiVersion === CLIENT_API_VERSION &&
			stored.bridgeVersion === CLIENT_BRIDGE_PROTOCOL_VERSION &&
			stored.compilerVersion === CLIENT_COMPILER_VERSION
		);
	});

const resetCompiles = Ref.set(compiled, []);

layer(database)((test) => {
	test.effect(
		"rebuilds a page built by an older compiler and bridge so it and its live publication render",
		() =>
			Effect.gen(function* () {
				yield* resetCompiles;
				const pages = yield* PagesService;
				const authoring = yield* PageAuthoringService;
				const { publishedArtifactHash } = yield* seedPage("dashboard", pageDefinition("dashboard"));
				const target = { kind: "saved-view" as const, reference: savedViewReference("dashboard") };
				const before = yield* pages.prepare({ id: owner }, target);
				assert(before.identity.kind === "page-saved-view", "page saved view");
				expect(before.identity.artifactHash).toBe(publishedArtifactHash);

				yield* authoring.rebuildStaleArtifacts();

				const row = yield* findPage("dashboard");
				const rebuilt = row.publishedArtifactHash;
				assert(rebuilt, "rebuilt artifact");
				expect(yield* Ref.get(compiled)).toEqual(["dashboard"]);
				expect(row.publishedArtifactHash).not.toBe(publishedArtifactHash);
				expect(row.draftArtifactHash).toBe(row.publishedArtifactHash);
				expect(yield* isCurrent(row.publishedArtifactHash)).toBe(true);
				expect(row).toMatchObject({
					updatedAt,
					draftRevision: 2,
					publishedRevision: 2,
					draftCompiledRevision: 2,
					publishedDefinitionHash: "definition-dashboard",
					publishedDefinition: pageDefinition("dashboard"),
				});
				expect(yield* pages.isIdentityCurrent(owner, before.identity)).toBe(false);

				const page = yield* pages.prepare({ id: owner }, target);
				assert(page.identity.kind === "page-saved-view", "page saved view");
				expect(page.identity.artifactHash).toBe(rebuilt);
				const document = yield* pages.document({ id: owner }, page.identity);
				expect(importsArtifact(document, row.publishedArtifactHash)).toBe(true);

				const reference = { pageId: "dashboard", kind: "page" as const };
				const live = yield* pages.preparePublication(owner, reference);
				expect(live.page?.artifactHash).toBe(rebuilt);
				expect(
					live.capturedComposition.identity.contributors.find(({ kind }) => kind === "page"),
				).toMatchObject({ artifactHash: row.publishedArtifactHash });
				const visitorDocument = yield* pages.publicationDocument(
					owner,
					live.composition.hash,
					reference,
					() => Effect.succeed(accessKey),
				);
				assert(visitorDocument, "live publication document");
				expect(importsArtifact(visitorDocument, row.publishedArtifactHash)).toBe(true);

				yield* authoring.rebuildStaleArtifacts();
				expect(yield* Ref.get(compiled)).toEqual(["dashboard"]);
			}),
	);

	test.effect(
		"rebuilds a draft from its own source and leaves a page that no longer compiles as it was",
		() =>
			Effect.gen(function* () {
				yield* resetCompiles;
				const authoring = yield* PageAuthoringService;
				const draft = pageDefinition("edited");
				const separate = yield* seedPage(
					"separate",
					pageDefinition("separate"),
					draft,
					yield* staleArtifact(draft),
				);
				const broken = yield* seedPage("broken", pageDefinition("broken"));

				yield* authoring.rebuildStaleArtifacts();

				expect([...(yield* Ref.get(compiled))].sort()).toEqual(["broken", "edited", "separate"]);
				const rebuilt = yield* findPage("separate");
				expect(rebuilt.publishedArtifactHash).not.toBe(separate.publishedArtifactHash);
				expect(rebuilt.draftArtifactHash).not.toBe(rebuilt.publishedArtifactHash);
				expect(yield* isCurrent(rebuilt.publishedArtifactHash)).toBe(true);
				expect(yield* isCurrent(rebuilt.draftArtifactHash)).toBe(true);
				const kept = yield* findPage("broken");
				expect(kept.publishedArtifactHash).toBe(broken.publishedArtifactHash);
				expect(kept.draftArtifactHash).toBe(broken.publishedArtifactHash);
				yield* Effect.flatMap(DatabaseSession, (session) =>
					session.run((db) => db.delete(tables.page).where(eq(tables.page.id, "broken"))),
				);
			}),
	);

	test.effect(
		"keeps a page published during its rebuild and retries when the compiler is down",
		() =>
			Effect.gen(function* () {
				yield* resetCompiles;
				const authoring = yield* PageAuthoringService;
				const repository = yield* PageAuthoringRepository;
				const { publishedArtifactHash } = yield* seedPage("raced", pageDefinition("raced"));
				const started = yield* Deferred.make<void>();
				const release = yield* Deferred.make<void>();
				yield* Ref.set(
					compileGate,
					Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
				);
				const rebuild = yield* Effect.forkChild(authoring.rebuildStaleArtifacts());
				yield* Deferred.await(started);
				yield* Ref.set(compileGate, Effect.void);
				const republished = {
					...pageClientArtifactMetadata("page", [moduleFile("republished")], {
						imports: [],
						pageDeclarationHash: pageDeclarationHash(pageDefinition("raced")),
					}),
					files: [moduleFile("republished")],
				};
				const current = yield* findPage("raced");
				const artifacts = yield* ClientArtifactsRepository;
				yield* (yield* DatabaseSession).transaction(
					artifacts
						.persistClientArtifact(republished)
						.pipe(
							Effect.andThen(
								repository.recordBuild(owner, "raced", current, republished.hash, true),
							),
						),
				);
				yield* Deferred.succeed(release, undefined);
				yield* Fiber.join(rebuild);
				const row = yield* findPage("raced");
				expect(row.publishedArtifactHash).toBe(republished.hash);
				expect(row.draftArtifactHash).toBe(republished.hash);
				expect(row.publishedArtifactHash).not.toBe(publishedArtifactHash);

				const unavailable = yield* seedPage("unavailable", pageDefinition("unavailable"));
				const failure = yield* Effect.flip(authoring.rebuildStaleArtifacts());
				expect(failure).toMatchObject({ reason: { code: "compiler-unavailable" } });
				expect((yield* findPage("unavailable")).publishedArtifactHash).toBe(
					unavailable.publishedArtifactHash,
				);
			}),
	);
});
