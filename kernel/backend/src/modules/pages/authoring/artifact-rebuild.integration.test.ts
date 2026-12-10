import { expect } from "bun:test";

import { CompilerWorkerUnavailable } from "@ryot-io/compiler-worker/pool";
import type { PageDefinition } from "@ryot-io/contract/modules/pages/schemas";
import type { SavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import { SavedViewId, UserId } from "@ryot-io/contract/schema/brands";
import { clientPluginCompilationFailure } from "@ryot-io/plugin-client-compiler/diagnostics";
import {
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
	clientArtifactFile,
	clientRuntimeArtifactMetadata,
	isCurrentServerArtifact,
	pageClientArtifactMetadata,
	pageDeclarationHash,
} from "@ryot-io/plugin-client-contract";
import { column, document, field, rows, table } from "@ryot-io/ryotql";
import { assert } from "@ryot-io/testing/assert";
import { partialFake } from "@ryot-io/testing/fakes";
import { layer } from "@voila.dev/effect-bun-test";
import { and, eq } from "drizzle-orm";
import { Deferred, Duration, Effect, Fiber, Layer, Ref } from "effect";

import { DefinitionCatalog } from "#modules/definitions/catalog";
import { DefinitionRepository } from "#modules/definitions/repository";
import { EntitiesRepository } from "#modules/entities/repository";
import { ClientArtifactGrantService } from "#modules/pages/bundles/grant-service";
import { ImageClientArtifacts } from "#modules/pages/bundles/image-artifacts";
import { ClientArtifactsRepository } from "#modules/pages/bundles/repository";
import { ClientArtifactStore } from "#modules/pages/bundles/store";
import { ClientPageCompositionService } from "#modules/pages/preparation/composition-service";
import { PagesRepository } from "#modules/pages/preparation/repository";
import { PagesService } from "#modules/pages/preparation/service";
import { ClientPluginCompiler } from "#modules/plugins/builds/client-compiler";
import { PluginRuntimeResolver } from "#modules/plugins/catalog/runtime-resolver";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { Broadcast, broadcastStatement } from "#platform/broadcast";
import { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { DeferredCompletions } from "#platform/jobs/completion";
import { JobQueue, jobWakeTopic } from "#platform/jobs/queue";
import { JobHandlers, JobWorkerLive } from "#platform/jobs/worker";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";
import { isolatedDatabaseLayer } from "#testing/isolated-database";

import { preparePageDefinition } from "./definition";
import { PageArtifactRebuildDispatcherLive, PageArtifactRebuildJobLive } from "./rebuild-job";
import { PageArtifactRebuildJob, pageNeedsUpdate, queuePageArtifactRebuild } from "./rebuild-queue";
import { PageAuthoringRepository } from "./repository";
import { PageAuthoringService } from "./service";

const encoder = new TextEncoder();
const accessKey = "g".repeat(43);
const updatedAt = new Date("2026-01-01T00:00:00.000Z");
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
const item = table("entity", "item");
const pageDefinition = (source: string, withQuery = false): PageDefinition => ({
	pluginDependencies: {},
	entry: "client/page.tsx",
	files: [{ path: "client/page.tsx", content: Buffer.from(source).toString("base64") }],
	queries: withQuery
		? document({ items: rows(item, { fields: [field("id", column(item, "id"))] }) })
		: { queries: {} },
});
const sourceOf = (definition: PageDefinition) =>
	Buffer.from(definition.files[0]?.content ?? "", "base64").toString();

const compiled = Ref.makeUnsafe<ReadonlyArray<string>>([]);
const gates = Ref.makeUnsafe<ReadonlyMap<string, Effect.Effect<void>>>(new Map());
const unavailable = Ref.makeUnsafe<ReadonlySet<string>>(new Set());
const compiler = Layer.succeed(
	ClientPluginCompiler,
	ClientPluginCompiler.of({
		compilePlugin: () => Effect.die("Page tests compile no plugins"),
		compilePage: (input) =>
			Effect.gen(function* () {
				const source = new TextDecoder().decode(input.files["client/page.tsx"]);
				yield* Ref.update(compiled, (sources) => [...sources, source]);
				yield* (yield* Ref.get(gates)).get(source) ?? Effect.void;
				if ((yield* Ref.get(unavailable)).has(source)) {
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
const database = (prefix: string) =>
	services.pipe(
		Layer.provideMerge(isolatedDatabaseLayer(prefix)),
		Layer.provide(makeAppConfigLayer()),
	);

const seedUser = (id: string, retiring = false) =>
	Effect.gen(function* () {
		const userId = UserId.make(id);
		yield* (yield* DatabaseSession).run((db) =>
			db
				.insert(tables.user)
				.values({
					name: id,
					id: userId,
					email: `${id}@test.local`,
					...(retiring ? { retiringAt: updatedAt } : {}),
				}),
		);
		return userId;
	});

const staleArtifact = (definition: PageDefinition) =>
	Effect.gen(function* () {
		const files = [moduleFile(`stale ${sourceOf(definition)}`)];
		const artifact = {
			...pageClientArtifactMetadata(
				"page",
				files,
				{ imports: [], pageDeclarationHash: pageDeclarationHash(definition) },
				{
					format: 1,
					apiVersion: 1,
					compilerVersion: CLIENT_COMPILER_VERSION - 1,
					bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION - 1,
				},
			),
			files,
		};
		yield* (yield* ClientArtifactsRepository).persistClientArtifact(artifact);
		return artifact.hash;
	});

const seedPage = (
	userId: UserId,
	id: string,
	stages: {
		readonly draft: PageDefinition;
		readonly published: null | PageDefinition;
		readonly draftArtifact: "own" | "none" | "published";
	},
) =>
	Effect.gen(function* () {
		const publishedArtifactHash = stages.published ? yield* staleArtifact(stages.published) : null;
		let draftArtifactHash = stages.draftArtifact === "published" ? publishedArtifactHash : null;
		if (stages.draftArtifact === "own") {
			draftArtifactHash = yield* staleArtifact(stages.draft);
		}
		yield* (yield* DatabaseSession).run((db) =>
			db
				.insert(tables.page)
				.values({
					id,
					userId,
					slug: id,
					name: id,
					updatedAt,
					origin: "user",
					draftRevision: 2,
					draftArtifactHash,
					publishedArtifactHash,
					draftDefinition: stages.draft,
					publishedDefinition: stages.published,
					draftDefinitionHash: `definition-${id}-draft`,
					publishedRevision: stages.published ? 2 : null,
					draftCompiledRevision: draftArtifactHash === null ? null : 2,
					publishedDefinitionHash: stages.published ? `definition-${id}-published` : null,
				}),
		);
		return { draftArtifactHash, publishedArtifactHash };
	});

const seedStalePage = (userId: UserId, id: string, source = `${id} source`) =>
	seedPage(userId, id, {
		draftArtifact: "published",
		draft: pageDefinition(source),
		published: pageDefinition(source),
	});

const findPage = (userId: UserId, id: string) =>
	Effect.gen(function* () {
		const row = yield* (yield* PageAuthoringRepository).find(userId, id);
		assert(row, "page exists");
		return row;
	});

const isCurrent = (hash: null | string) =>
	Effect.gen(function* () {
		assert(hash, "artifact hash exists");
		const stored = yield* (yield* ClientArtifactsRepository).describe(hash);
		assert(stored, "artifact exists");
		return isCurrentServerArtifact(stored);
	});

const compiledFrom = (prefix: string) =>
	Effect.map(Ref.get(compiled), (sources) => sources.filter((source) => source.startsWith(prefix)));

const gate = (source: string) =>
	Effect.gen(function* () {
		const started = yield* Deferred.make<void>();
		const release = yield* Deferred.make<void>();
		yield* Ref.update(gates, (current) =>
			new Map(current).set(
				source,
				Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(release))),
			),
		);
		return {
			started: Deferred.await(started),
			release: Ref.update(gates, (current) => {
				const next = new Map(current);
				next.delete(source);
				return next;
			}).pipe(Effect.andThen(Deferred.succeed(release, undefined))),
		};
	});

const rebuild = Effect.flatMap(PageAuthoringService, (authoring) =>
	authoring.rebuildStaleArtifacts(),
);

layer(database("page_artifact_rebuild"))((test) => {
	test.effect(
		"rebuilds a page built by an older compiler and bridge so it and its live publication render",
		() =>
			Effect.gen(function* () {
				const owner = yield* seedUser("render-owner");
				const pages = yield* PagesService;
				const { publishedArtifactHash } = yield* seedStalePage(owner, "render-dashboard");
				const target = {
					kind: "saved-view" as const,
					reference: savedViewReference("render-dashboard"),
				};
				assert(publishedArtifactHash, "stale artifact");
				const before = yield* pages.prepare({ id: owner }, target);
				assert(before.identity.kind === "page-saved-view", "page saved view");
				expect(before.identity.artifactHash).toBe(publishedArtifactHash);

				yield* rebuild;

				const row = yield* findPage(owner, "render-dashboard");
				const rebuilt = row.publishedArtifactHash;
				assert(rebuilt, "rebuilt artifact");
				expect(yield* compiledFrom("render-dashboard")).toEqual(["render-dashboard source"]);
				expect(rebuilt).not.toBe(publishedArtifactHash);
				expect(row.draftArtifactHash).toBe(rebuilt);
				expect(yield* isCurrent(rebuilt)).toBe(true);
				expect(row).toMatchObject({
					updatedAt,
					draftRevision: 2,
					publishedRevision: 2,
					draftCompiledRevision: 2,
					publishedDefinition: pageDefinition("render-dashboard source"),
					publishedDefinitionHash: "definition-render-dashboard-published",
				});
				expect(yield* pages.isIdentityCurrent(owner, before.identity)).toBe(false);

				const page = yield* pages.prepare({ id: owner }, target);
				assert(page.identity.kind === "page-saved-view", "page saved view");
				expect(page.identity.artifactHash).toBe(rebuilt);
				const ownerDocument = yield* pages.document({ id: owner }, page.identity);
				expect(
					Object.values(ownerDocument.importMap.imports).some((url) => url.includes(rebuilt)),
				).toBe(true);

				const reference = { kind: "page" as const, pageId: "render-dashboard" };
				const live = yield* pages.preparePublication(owner, reference);
				expect(live.page?.artifactHash).toBe(rebuilt);
				expect(
					live.capturedComposition.identity.contributors.find(({ kind }) => kind === "page"),
				).toMatchObject({ artifactHash: rebuilt });
				const visitorDocument = yield* pages.publicationDocument(
					owner,
					live.composition.hash,
					reference,
					() => Effect.succeed(accessKey),
				);
				assert(visitorDocument, "live publication document");
				expect(
					Object.values(visitorDocument.importMap.imports).some((url) => url.includes(rebuilt)),
				).toBe(true);

				yield* rebuild;
				expect(yield* compiledFrom("render-dashboard")).toHaveLength(1);
			}),
	);

	test.effect(
		"rebuilds each stage from its own source and keeps a page whose source no longer compiles",
		() =>
			Effect.gen(function* () {
				const owner = yield* seedUser("stages-owner");
				const separate = yield* seedPage(owner, "stages-separate", {
					draftArtifact: "own",
					draft: pageDefinition("stages-separate draft"),
					published: pageDefinition("stages-separate published"),
				});
				const publishedOnly = yield* seedPage(owner, "stages-published-only", {
					draftArtifact: "none",
					draft: pageDefinition("stages-published-only draft"),
					published: pageDefinition("stages-published-only published"),
				});
				const draftOnly = yield* seedPage(owner, "stages-draft-only", {
					published: null,
					draftArtifact: "own",
					draft: pageDefinition("stages-draft-only draft"),
				});
				const broken = yield* seedStalePage(owner, "stages-broken");

				yield* rebuild;

				expect([...(yield* compiledFrom("stages-"))].sort()).toEqual([
					"stages-broken source",
					"stages-draft-only draft",
					"stages-published-only published",
					"stages-separate draft",
					"stages-separate published",
				]);
				const rebuilt = yield* findPage(owner, "stages-separate");
				expect(rebuilt.publishedArtifactHash).not.toBe(separate.publishedArtifactHash);
				expect(rebuilt.draftArtifactHash).not.toBe(separate.draftArtifactHash);
				expect(rebuilt.draftArtifactHash).not.toBe(rebuilt.publishedArtifactHash);
				expect(yield* isCurrent(rebuilt.publishedArtifactHash)).toBe(true);
				expect(yield* isCurrent(rebuilt.draftArtifactHash)).toBe(true);
				const published = yield* findPage(owner, "stages-published-only");
				expect(published.publishedArtifactHash).not.toBe(publishedOnly.publishedArtifactHash);
				expect(published.draftArtifactHash).toBeNull();
				const draft = yield* findPage(owner, "stages-draft-only");
				expect(draft.draftArtifactHash).not.toBe(draftOnly.draftArtifactHash);
				expect(draft.publishedArtifactHash).toBeNull();
				expect(yield* isCurrent(draft.draftArtifactHash)).toBe(true);
				const kept = yield* findPage(owner, "stages-broken");
				expect(kept.publishedArtifactHash).toBe(broken.publishedArtifactHash);
				expect(kept.draftArtifactHash).toBe(broken.publishedArtifactHash);
			}),
	);

	test.effect(
		"rebuilds the other pages when one page's compile is unavailable, then fails once",
		() =>
			Effect.gen(function* () {
				const owner = yield* seedUser("unavailable-owner");
				const first = yield* seedStalePage(owner, "unavailable-a");
				yield* seedStalePage(owner, "unavailable-b");
				yield* Ref.update(unavailable, (sources) => new Set(sources).add("unavailable-a source"));

				const failure = yield* Effect.flip(rebuild);

				expect(failure).toMatchObject({ reason: { code: "compiler-unavailable" } });
				expect((yield* findPage(owner, "unavailable-a")).publishedArtifactHash).toBe(
					first.publishedArtifactHash,
				);
				expect(
					yield* isCurrent((yield* findPage(owner, "unavailable-b")).publishedArtifactHash),
				).toBe(true);
			}).pipe(Effect.ensuring(Ref.set(unavailable, new Set()))),
	);

	test.effect("tells the owner a page needs updating only once no rebuild is pending for it", () =>
		Effect.gen(function* () {
			const owner = yield* seedUser("notice-owner");
			const session = yield* DatabaseSession;
			const clearRebuilds = session.run((db) =>
				db.delete(tables.job).where(eq(tables.job.kind, PageArtifactRebuildJob.name)),
			);
			const needsUpdate = (id: string) =>
				Effect.map(
					session.run((db) =>
						db
							.select({
								value: pageNeedsUpdate({
									draft: tables.page.draftArtifactHash,
									published: tables.page.publishedArtifactHash,
								}),
							})
							.from(tables.page)
							.where(eq(tables.page.id, id)),
					),
					([row]) => row?.value,
				);
			yield* seedStalePage(owner, "notice-broken");
			yield* seedStalePage(owner, "notice-fixable");
			yield* clearRebuilds;
			yield* queuePageArtifactRebuild(yield* JobQueue.make);
			expect(yield* needsUpdate("notice-broken")).toBe(false);

			yield* rebuild;
			yield* clearRebuilds;

			expect(yield* needsUpdate("notice-broken")).toBe(true);
			expect(yield* needsUpdate("notice-fixable")).toBe(false);
		}),
	);

	test.effect("skips pages of an account that is being retired", () =>
		Effect.gen(function* () {
			const owner = yield* seedUser("retiring-owner", true);
			const { publishedArtifactHash } = yield* seedStalePage(owner, "retiring-page");

			yield* rebuild;

			expect(yield* compiledFrom("retiring-page")).toEqual([]);
			expect((yield* findPage(owner, "retiring-page")).publishedArtifactHash).toBe(
				publishedArtifactHash,
			);
		}),
	);

	test.effect("rebuilds pages past the first batch", () =>
		Effect.gen(function* () {
			const owner = yield* seedUser("batch-owner");
			const ids = Array.from(
				{ length: 105 },
				(_, index) => `batch-${String(index).padStart(3, "0")}`,
			);
			for (const id of ids) {
				yield* seedStalePage(owner, id);
			}

			yield* rebuild;

			expect(yield* compiledFrom("batch-")).toHaveLength(ids.length);
			for (const id of ids) {
				expect(yield* isCurrent((yield* findPage(owner, id)).publishedArtifactHash)).toBe(true);
			}
		}),
	);

	test.effect(
		"loads an outdated artifact with its recorded versions and refuses to retain it for a snapshot",
		() =>
			Effect.gen(function* () {
				const owner = yield* seedUser("load-owner");
				const { publishedArtifactHash } = yield* seedStalePage(owner, "load-page");
				assert(publishedArtifactHash, "stale artifact");
				const loaded = yield* (yield* ClientArtifactsRepository).loadClientArtifact(
					publishedArtifactHash,
				);
				expect(loaded).toMatchObject({
					compilerVersion: CLIENT_COMPILER_VERSION - 1,
					bridgeVersion: CLIENT_BRIDGE_PROTOCOL_VERSION - 1,
				});
				const failure = yield* Effect.flip(
					(yield* ClientArtifactStore).retain([runtime.hash, publishedArtifactHash]),
				);
				expect(failure).toMatchObject({
					hash: publishedArtifactHash,
					_tag: "ClientArtifactOutdated",
				});
			}),
	);

	test.effect("keeps a page published while the rebuild compiles", () =>
		Effect.gen(function* () {
			const owner = yield* seedUser("publish-owner");
			const authoring = yield* PageAuthoringService;
			const { publishedArtifactHash } = yield* seedStalePage(owner, "publish-page");
			const compiling = yield* gate("publish-page source");
			const running = yield* Effect.forkChild(rebuild);
			yield* compiling.started;
			yield* authoring.replaceDraft(
				{ kind: "user", userId: owner },
				{
					pageId: "publish-page",
					expectedDraftRevision: 2,
					definition: pageDefinition("publish-page edited"),
				},
			);
			const published = yield* authoring.publish(owner, {
				pageId: "publish-page",
				expectedDraftRevision: 3,
			});
			yield* compiling.release;
			yield* Fiber.join(running);

			const row = yield* findPage(owner, "publish-page");
			expect(published.artifactHash).not.toBe(publishedArtifactHash);
			expect(row.publishedArtifactHash).toBe(published.artifactHash);
			expect(row.draftArtifactHash).toBe(published.artifactHash);
		}),
	);

	test.effect("rebuilds the published page while a draft edit clears the compiled draft", () =>
		Effect.gen(function* () {
			const owner = yield* seedUser("edit-owner");
			const authoring = yield* PageAuthoringService;
			const { publishedArtifactHash } = yield* seedStalePage(owner, "edit-page");
			const compiling = yield* gate("edit-page source");
			const running = yield* Effect.forkChild(rebuild);
			yield* compiling.started;
			yield* authoring.replaceDraft(
				{ kind: "user", userId: owner },
				{
					pageId: "edit-page",
					expectedDraftRevision: 2,
					definition: pageDefinition("edit-page edited"),
				},
			);
			yield* compiling.release;
			yield* Fiber.join(running);

			const row = yield* findPage(owner, "edit-page");
			expect(row.publishedArtifactHash).not.toBe(publishedArtifactHash);
			expect(yield* isCurrent(row.publishedArtifactHash)).toBe(true);
			expect(row.draftArtifactHash).toBeNull();
			expect(row.draftCompiledRevision).toBeNull();
		}),
	);

	test.effect(
		"keeps a compiled draft published during the rebuild and queues another rebuild",
		() =>
			Effect.gen(function* () {
				const owner = yield* seedUser("compiled-owner");
				const authoring = yield* PageAuthoringService;
				const session = yield* DatabaseSession;
				const draft = yield* preparePageDefinition(pageDefinition("compiled-page source", true));
				const { publishedArtifactHash } = yield* seedStalePage(owner, "compiled-page");
				assert(publishedArtifactHash, "stale artifact");
				yield* session.run((db) =>
					db
						.update(tables.page)
						.set({ draftDefinition: draft.definition, draftDefinitionHash: draft.definitionHash })
						.where(eq(tables.page.id, "compiled-page")),
				);
				const compiling = yield* gate("compiled-page source");
				const running = yield* Effect.forkChild(rebuild);
				yield* compiling.started;
				const published = yield* authoring.publishCompiledDraft(
					owner,
					{
						draftRevision: 2,
						pageId: "compiled-page",
						artifactHash: publishedArtifactHash,
						definitionHash: draft.definitionHash,
					},
					"publish-compiled",
				);
				expect(published?.artifactHash).toBe(publishedArtifactHash);
				yield* compiling.release;
				yield* Fiber.join(running);

				const row = yield* findPage(owner, "compiled-page");
				expect(row.publishedDefinitionHash).toBe(draft.definitionHash);
				expect(row.publishedArtifactHash).toBe(publishedArtifactHash);
				expect(row.draftArtifactHash).not.toBe(publishedArtifactHash);
				expect(yield* isCurrent(row.draftArtifactHash)).toBe(true);
				const queued = yield* session.run((db) =>
					db
						.select()
						.from(tables.job)
						.where(
							and(
								eq(tables.job.kind, PageArtifactRebuildJob.name),
								eq(tables.job.status, "queued"),
							),
						),
				);
				expect(queued).toHaveLength(1);
			}),
	);

	test.effect("lets a publish that finishes after the rebuild replace the rebuilt page", () =>
		Effect.gen(function* () {
			const owner = yield* seedUser("late-owner");
			const authoring = yield* PageAuthoringService;
			yield* seedStalePage(owner, "late-page");
			yield* authoring.replaceDraft(
				{ kind: "user", userId: owner },
				{
					pageId: "late-page",
					expectedDraftRevision: 2,
					definition: pageDefinition("late-page edited"),
				},
			);
			const compiling = yield* gate("late-page edited");
			const publishing = yield* Effect.forkChild(
				authoring.publish(owner, { pageId: "late-page", expectedDraftRevision: 3 }),
			);
			yield* compiling.started;
			yield* rebuild;
			const rebuilt = (yield* findPage(owner, "late-page")).publishedArtifactHash;
			expect(yield* isCurrent(rebuilt)).toBe(true);
			yield* compiling.release;
			const published = yield* Fiber.join(publishing);

			const row = yield* findPage(owner, "late-page");
			expect(published.artifactHash).not.toBe(rebuilt);
			expect(row.publishedArtifactHash).toBe(published.artifactHash);
			expect(row.draftArtifactHash).toBe(published.artifactHash);
		}),
	);
});

const jobs = Layer.mergeAll(
	JobQueue.layer,
	Layer.effect(Broadcast, Broadcast.make),
	Layer.succeed(DeferredCompletions, DeferredCompletions.of({ complete: () => Effect.void })),
).pipe(Layer.provideMerge(database("page_artifact_rebuild_job")));

const rebuildJobs = Effect.flatMap(DatabaseSession, (session) =>
	session.run((db) =>
		db.select().from(tables.job).where(eq(tables.job.kind, PageArtifactRebuildJob.name)),
	),
);

const eventually = <A, E, R>(check: Effect.Effect<A, E, R>, done: (value: A) => boolean) =>
	Effect.gen(function* () {
		for (let attempt = 0; attempt < 200; attempt++) {
			if (done(yield* check)) {
				return yield* Effect.void;
			}
			yield* Effect.sleep(Duration.millis(50));
		}
		return yield* Effect.die(new Error("The rebuild job did not settle"));
	});

layer(jobs, { excludeTestServices: true })((test) => {
	test.effect(
		"queues one rebuild per start and retries it after the compiler was unavailable",
		() =>
			Effect.gen(function* () {
				const owner = yield* seedUser("job-owner");
				const session = yield* DatabaseSession;
				const { publishedArtifactHash } = yield* seedStalePage(owner, "job-page");
				yield* Ref.update(unavailable, (sources) => new Set(sources).add("job-page source"));

				yield* Layer.build(PageArtifactRebuildDispatcherLive);
				yield* Layer.build(PageArtifactRebuildDispatcherLive);
				expect(yield* rebuildJobs).toMatchObject([{ attempts: 0, status: "queued" }]);

				yield* Layer.build(
					JobWorkerLive.pipe(
						Layer.provide(PageArtifactRebuildJobLive),
						Layer.provide(JobHandlers.layer),
					),
				);
				yield* eventually(
					rebuildJobs,
					([queued]) => queued?.status === "queued" && queued.attempts === 1,
				);
				expect((yield* findPage(owner, "job-page")).publishedArtifactHash).toBe(
					publishedArtifactHash,
				);

				yield* Ref.set(unavailable, new Set());
				yield* session.run((db) =>
					db
						.update(tables.job)
						.set({ runAt: updatedAt })
						.where(eq(tables.job.kind, PageArtifactRebuildJob.name)),
				);
				yield* session.run((db) =>
					db.execute(broadcastStatement(jobWakeTopic, PageArtifactRebuildJob.name)),
				);
				yield* eventually(rebuildJobs, (queued) => queued.length === 0);
				expect(yield* isCurrent((yield* findPage(owner, "job-page")).publishedArtifactHash)).toBe(
					true,
				);
			}).pipe(Effect.ensuring(Ref.set(unavailable, new Set()))),
	);
});
