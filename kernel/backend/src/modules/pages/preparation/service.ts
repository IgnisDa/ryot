import type { CurrentUserValue } from "@ryot-io/contract/auth-middleware";
import type { DbError } from "@ryot-io/contract/errors";
import {
	ClientPageDocumentStale,
	ClientPagePreparationError,
	type ClientPageTarget,
	type ClientRendererDefinition,
	type PreparedClientPage,
} from "@ryot-io/contract/modules/pages/schemas";
import { builtinSavedViewReference } from "@ryot-io/contract/modules/plugins/references";
import type { PublicationPageReference } from "@ryot-io/contract/modules/publications/schemas";
import type { SavedViewRenderer } from "@ryot-io/contract/modules/saved-views/schemas";
import { type PluginPackageId, SavedViewId, type UserId } from "@ryot-io/contract/schema/brands";
import { kernelPublicationRenderer } from "@ryot-io/kernel-renderers";
import { pageDeclarationHash } from "@ryot-io/plugin-client-contract";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { Context, Effect, Layer } from "effect";

import { EntitiesRepository } from "#modules/entities/repository";
import { ClientArtifactGrantService } from "#modules/pages/bundles/grant-service";
import { ImageClientArtifacts } from "#modules/pages/bundles/image-artifacts";
import { ClientArtifactStore } from "#modules/pages/bundles/store";
import {
	type AvailablePlugin,
	type DraftPlugin,
	PluginRuntimeResolver,
} from "#modules/plugins/catalog/runtime-resolver";
import { SavedViewsRepository } from "#modules/saved-views/repository";

import { type CapturedClientPageComposition, clientPageArtifactHashes } from "./composition";
import { ClientPageCompositionService } from "./composition-service";
import { generateClientDocument, generateClientDocumentWithAccess } from "./document";
import {
	clientPageCodeContributors,
	clientPageGraphFromIdentity,
	type GraphPlugin,
	resolveClientPageGraph,
	type ResolvedClientPageGraph,
} from "./graph";
import { getKernelClientRenderer, getKernelEntityRenderer } from "./kernel-renderers";
import {
	clientPageOperationTargets,
	operationTargetsCurrent,
	resolvePluginPageTarget,
	resolvePluginRoute,
	resolvePluginRoutePlugin,
} from "./prepare";
import type { PublishedPage } from "./published-page";
import { PagesRepository } from "./repository";

const savedViewUnavailable = () =>
	new ClientPagePreparationError({ reason: { code: "saved-view-unavailable" } });

type PageAuthority = Pick<
	Extract<PreparedClientPage["identity"], { readonly kind: "page-saved-view" }>,
	"pageId" | "revision" | "writeAccess" | "artifactHash" | "definitionHash" | "authorityRevision"
>;

const pageIdentity = (page: PageAuthority) => ({
	pageId: page.pageId,
	revision: page.revision,
	writeAccess: page.writeAccess,
	artifactHash: page.artifactHash,
	definitionHash: page.definitionHash,
	authorityRevision: page.authorityRevision,
});
const pageContext = (page: PageAuthority & { readonly stage: "draft" | "published" }) => ({
	stage: page.stage,
	pageId: page.pageId,
	kind: "page" as const,
	revision: page.revision,
	writeAccess: page.writeAccess,
	definitionHash: page.definitionHash,
	authorityRevision: page.authorityRevision,
});

export class PagesService extends Context.Service<PagesService>()(
	"@ryot-io/kernel-backend/modules/pages/preparation/service/PagesService",
	{
		make: Effect.gen(function* () {
			const entities = yield* EntitiesRepository;
			const repository = yield* PagesRepository;
			const savedViews = yield* SavedViewsRepository;
			const compositions = yield* ClientPageCompositionService;
			const artifactStore = yield* ClientArtifactStore;
			const artifactGrants = yield* ClientArtifactGrantService;
			const image = yield* ImageClientArtifacts;
			const runtimeArtifactHash = image.runtime.artifact.hash;
			const rendererArtifact = (name: string, sourceHash: string) => {
				const renderer = image.renderers.get(name);
				if (!renderer) {
					throw new Error(`Kernel renderer artifact is missing: ${name}`);
				}
				if (renderer.sourceHash !== sourceHash) {
					throw new Error(`Kernel renderer artifact source hash mismatch: ${name}`);
				}
				return renderer.artifact;
			};
			const pluginRuntime = yield* PluginRuntimeResolver;
			const listAvailable = (userId: CurrentUserValue["id"]) =>
				pluginRuntime.listPluginsAvailableToUser(userId, true);
			const resolveUserPackage = (userId: CurrentUserValue["id"]) => (packageId: PluginPackageId) =>
				pluginRuntime.resolveUserPackage(userId, packageId);
			const resolveKernelRendererGraph = (
				available: ReadonlyArray<GraphPlugin>,
				kernel: {
					readonly name: string;
					readonly sourceHash: string;
					readonly definition: ClientRendererDefinition;
				},
			) => {
				const artifact = rendererArtifact(kernel.name, kernel.sourceHash);
				return resolveClientPageGraph({
					kernel: true,
					plugins: available,
					runtimeArtifactHash,
					rendererName: kernel.name,
					definition: kernel.definition,
					sourceHash: kernel.sourceHash,
					clientImports: artifact.imports,
					rendererArtifactHash: artifact.hash,
				});
			};
			const resolvePluginTarget = Effect.fn(function* (
				userId: CurrentUserValue["id"],
				target: Extract<ClientPageTarget, { kind: "entity" | "plugin-route" }>,
				available: ReadonlyArray<AvailablePlugin>,
			) {
				const resolved = yield* resolvePluginPageTarget({
					target,
					plugins: available,
					resolvePackage: resolveUserPackage(userId),
					findEntity: (entityId) => entities.getClientPageEntityForUser({ userId, entityId }),
				});
				if (resolved.kind === "kernel-entity") {
					const kernel = getKernelEntityRenderer(resolved.entity.entitySchemaSlug);
					if (!kernel) {
						return yield* new ClientPagePreparationError({
							reason: {
								ownerPluginId: null,
								entityId: resolved.entity.entityId,
								code: "entity-detail-page-not-registered",
								entitySchemaSlug: resolved.entity.entitySchemaSlug,
							},
						});
					}
					const graph = yield* resolveKernelRendererGraph(available, kernel);
					return { ...resolved, graph };
				}
				const graph = yield* resolveClientPageGraph({
					plugins: available,
					runtimeArtifactHash,
					plugin: resolved.plugin,
					exportName: resolved.exportName,
					application: target.kind === "plugin-route" ? "plugin-route" : "page",
				});
				return { ...resolved, graph };
			});
			const resolvePluginDraft = Effect.fn(function* (
				userId: UserId,
				target: Extract<ClientPageTarget, { kind: "plugin-draft" }>,
				available: ReadonlyArray<AvailablePlugin>,
			) {
				const plugin = yield* pluginRuntime.findDraftPlugin({ ...target, userId });
				if (!plugin?.manifest.client) {
					return yield* new ClientPagePreparationError({
						reason: { pluginId: target.pluginId, code: "plugin-draft-stale" },
					});
				}
				const plugins: ReadonlyArray<DraftPlugin | AvailablePlugin> = [
					...available.filter(({ id }) => id !== plugin.id),
					plugin,
				];
				const { params, exportName } = yield* resolvePluginRoute(
					plugin,
					plugin.manifest.client,
					target.path,
				);
				const graph = yield* resolveClientPageGraph({
					plugin,
					plugins,
					exportName,
					runtimeArtifactHash,
					application: "plugin-route",
				});
				return { graph, params, plugin, plugins, exportName };
			});
			const compositionFor = (
				composition: Effect.Success<ReturnType<typeof compositions.getOrMaterialize>>,
			) => ({
				hash: composition.compositionHash,
				format: composition.identity.format,
				apiVersion: composition.identity.apiVersion,
				bridgeVersion: composition.identity.bridgeVersion,
				compilerVersion: composition.identity.compilerVersion,
			});
			const publishedPage = Effect.fn("Pages.publishedPage")(function* (
				userId: UserId,
				pageId: string,
			) {
				const row = yield* repository.findPage(userId, pageId);
				if (
					!row?.publishedDefinition ||
					row.publishedRevision === null ||
					!row.publishedArtifactHash ||
					!row.publishedDefinitionHash
				) {
					return yield* new ClientPagePreparationError({
						reason: { pageId, code: "page-unavailable" },
					});
				}
				return {
					pageId,
					name: row.name,
					revision: row.publishedRevision,
					definition: row.publishedDefinition,
					artifactHash: row.publishedArtifactHash,
					authorityRevision: row.authorityRevision,
					definitionHash: row.publishedDefinitionHash,
				} satisfies PublishedPage;
			});
			const pageGraph = Effect.fn("Pages.pageGraph")(function* (
				page: PublishedPage,
				available: readonly GraphPlugin[],
			) {
				const artifact = yield* artifactStore.describe(page.artifactHash);
				if (
					!artifact ||
					!("pageDeclarationHash" in artifact) ||
					artifact.pageDeclarationHash !== pageDeclarationHash(page.definition)
				) {
					return yield* new ClientPagePreparationError({
						reason: { pageId: page.pageId, code: "page-unavailable" },
					});
				}
				return yield* resolveClientPageGraph({
					...page,
					page: true,
					plugins: available,
					runtimeArtifactHash,
					clientImports: artifact.imports,
				});
			});
			const resolvePage = Effect.fn(function* (
				userId: UserId,
				pageId: string,
				available: ReadonlyArray<GraphPlugin>,
				preview?: Extract<ClientPageTarget, { kind: "page-preview" }>,
			) {
				const row = yield* preview
					? repository.findCompiledDraft(userId, preview)
					: repository.findPage(userId, pageId);
				const unavailable = () =>
					new ClientPagePreparationError({
						reason: { pageId, code: preview ? "page-preview-stale" : "page-unavailable" },
					});
				if (!row) {
					return yield* unavailable();
				}
				const definition = preview ? row.draftDefinition : row.publishedDefinition;
				const revision = preview ? row.draftCompiledRevision : row.publishedRevision;
				const artifactHash = preview ? row.draftArtifactHash : row.publishedArtifactHash;
				const definitionHash = preview ? row.draftDefinitionHash : row.publishedDefinitionHash;
				if (!definition || revision === null || !artifactHash || !definitionHash) {
					return yield* unavailable();
				}
				const graph = yield* pageGraph(
					{
						pageId,
						revision,
						definition,
						artifactHash,
						definitionHash,
						name: row.name,
						authorityRevision: row.authorityRevision,
					},
					available,
				);
				return {
					graph,
					pageId,
					revision,
					artifactHash,
					definitionHash,
					kind: "page" as const,
					authorityRevision: row.authorityRevision,
					writeAccess: preview ? false : row.writeAccess,
					stage: preview ? ("draft" as const) : ("published" as const),
				};
			});
			const rendererGraph = Effect.fn(function* <Plugin extends GraphPlugin>(
				available: ReadonlyArray<Plugin>,
				renderer: SavedViewRenderer,
				userId: UserId,
			) {
				if (renderer.kind === "page") {
					return yield* resolvePage(userId, renderer.pageId, available);
				}
				if (renderer.kind === "kernel") {
					const kernel = getKernelClientRenderer(renderer.name);
					if (!kernel) {
						return yield* savedViewUnavailable();
					}
					const graph = yield* resolveKernelRendererGraph(available, kernel);
					return { graph, kernel, kind: "kernel" as const };
				}
				const plugin = available.find((candidate) => candidate.id === renderer.pluginId);
				if (plugin?.health !== "ready" || !plugin.manifest.client) {
					return yield* new ClientPagePreparationError({
						reason: { code: "plugin-unavailable", pluginId: renderer.pluginId },
					});
				}
				const graph = yield* resolveClientPageGraph({
					plugin,
					plugins: available,
					runtimeArtifactHash,
					application: "page",
					exportName: renderer.exportName,
				});
				return { graph, plugin, kind: "plugin" as const, exportName: renderer.exportName };
			});
			const resolveSavedTarget = Effect.fn(function* (
				userId: CurrentUserValue["id"],
				target: ClientPageTarget,
				available: ReadonlyArray<AvailablePlugin>,
			) {
				if (target.kind === "saved-view") {
					return target;
				}
				if (target.kind !== "plugin-route" || target.path !== "/") {
					return null;
				}
				const { plugin, client } = yield* resolvePluginRoutePlugin({
					plugins: available,
					packageId: target.packageId,
					resolvePackage: resolveUserPackage(userId),
				});
				const selected = yield* repository.findHomeSavedView(userId, plugin.id);
				const reference =
					selected ??
					(client.homeView === null ? null : builtinSavedViewReference(plugin.id, client.homeView));
				return reference === null ? null : { reference, kind: "saved-view" as const };
			});
			const resolveSelection = Effect.fn(function* (
				userId: CurrentUserValue["id"],
				requestedTarget: ClientPageTarget,
				available: ReadonlyArray<AvailablePlugin>,
			) {
				const target =
					(yield* resolveSavedTarget(userId, requestedTarget, available)) ?? requestedTarget;
				const operationTargets = clientPageOperationTargets(available);
				if (target.kind === "plugin-draft") {
					const draft = yield* resolvePluginDraft(userId, target, available);
					return { draft, target, kind: "plugin-draft" as const };
				}
				if (target.kind === "page-preview") {
					const renderer = yield* resolvePage(userId, target.pageId, available, target);
					return { target, renderer, operationTargets: [], kind: "page-preview" as const };
				}
				if (target.kind === "saved-view") {
					const view = yield* savedViews.findByReference(userId, target.reference);
					if (!view) {
						return yield* savedViewUnavailable();
					}
					const prepared = { view, viewId: SavedViewId.make(view.id) };
					const renderer = yield* rendererGraph(available, prepared.view.renderer, userId);
					return {
						target,
						renderer,
						prepared,
						requestedTarget,
						operationTargets,
						kind: "saved-view" as const,
					};
				}
				const page = yield* resolvePluginTarget(userId, target, available);
				return { page, target, operationTargets, kind: "page" as const };
			});
			const prepare = Effect.fn("Pages.prepare")(function* (
				user: Pick<CurrentUserValue, "id">,
				requestedTarget: ClientPageTarget,
			) {
				const available = yield* listAvailable(user.id);
				const selection = yield* resolveSelection(user.id, requestedTarget, available).pipe(
					Effect.withSpan("Pages.resolve-target"),
				);
				let graph: ResolvedClientPageGraph;
				if (selection.kind === "plugin-draft") {
					graph = selection.draft.graph;
				} else if (selection.kind === "saved-view" || selection.kind === "page-preview") {
					graph = selection.renderer.graph;
				} else {
					graph = selection.page.graph;
				}
				const composition = yield* compositions.getOrMaterialize(graph);
				if (selection.kind === "plugin-draft") {
					const { draft, target } = selection;
					const contributors = clientPageCodeContributors(graph.identity, draft.plugins);
					return {
						composition: compositionFor(composition),
						draftCatalogs: yield* pluginRuntime.revisionCatalogs(draft.plugin.pluginRevisionId),
						context: {
							target,
							view: null,
							settings: {},
							contributors,
							dataSources: null,
							route: { params: draft.params },
							renderer: {
								kind: "plugin" as const,
								pluginId: draft.plugin.id,
								exportName: draft.exportName,
							},
						},
						identity: {
							target,
							contributors,
							operationTargets: [],
							pluginId: draft.plugin.id,
							exportName: draft.exportName,
							kind: "plugin-draft" as const,
							compositionKey: graph.compositionKey,
							contentHash: draft.plugin.contentHash,
							compositionHash: composition.compositionHash,
						},
					};
				}
				if (selection.kind === "page-preview") {
					const { target, renderer } = selection;
					return {
						composition: compositionFor(composition),
						context: {
							target,
							view: null,
							settings: {},
							dataSources: null,
							route: { params: {} },
							renderer: pageContext(renderer),
							contributors: clientPageCodeContributors(graph.identity, available),
						},
						identity: {
							kind: "page-preview" as const,
							...pageIdentity(renderer),
							target,
							operationTargets: [],
							writeAccess: false as const,
							compositionKey: graph.compositionKey,
							compositionHash: composition.compositionHash,
							contributors: clientPageCodeContributors(graph.identity, available),
						},
					};
				}
				if (selection.kind === "saved-view") {
					const { prepared, renderer } = selection;
					const base = {
						savedViewId: prepared.viewId,
						viewRevision: prepared.view.revision,
						compositionKey: graph.compositionKey,
						compositionHash: composition.compositionHash,
						operationTargets: selection.operationTargets,
						contributors: clientPageCodeContributors(graph.identity, available),
						target:
							selection.requestedTarget.kind === "plugin-route"
								? selection.requestedTarget
								: selection.target,
					};
					let rendererContext: PreparedClientPage["context"]["renderer"];
					let identity: PreparedClientPage["identity"];
					if (renderer.kind === "page") {
						rendererContext = pageContext(renderer);
						identity = { ...base, ...pageIdentity(renderer), kind: "page-saved-view" };
					} else if (renderer.kind === "kernel") {
						rendererContext = { kind: "kernel", name: renderer.kernel.name };
						identity = {
							...base,
							kind: "kernel-saved-view",
							rendererName: renderer.kernel.name,
							sourceHash: renderer.kernel.sourceHash,
						};
					} else {
						rendererContext = {
							kind: "plugin",
							pluginId: renderer.plugin.id,
							exportName: renderer.exportName,
						};
						identity = {
							...base,
							kind: "plugin-saved-view",
							pluginId: renderer.plugin.id,
							exportName: renderer.exportName,
							contentHash: renderer.plugin.contentHash,
							installationId: renderer.plugin.installationId,
						};
					}
					return {
						identity,
						composition: compositionFor(composition),
						context: {
							route: { params: {} },
							target: selection.target,
							renderer: rendererContext,
							contributors: base.contributors,
							settings: prepared.view.settings,
							dataSources: prepared.view.dataSources,
							view: { name: prepared.view.name, icon: prepared.view.icon },
						},
					};
				}
				const resolved = selection.page;
				const contextTarget =
					selection.target.kind === "entity" && resolved.entity
						? {
								...selection.target,
								entitySchemaSlug: resolved.entity.entitySchemaSlug,
								entitySchemaPluginId: resolved.entity.ownerPluginId,
							}
						: selection.target;
				const base = {
					target: selection.target,
					compositionKey: graph.compositionKey,
					operationTargets: selection.operationTargets,
					compositionHash: composition.compositionHash,
					contributors: clientPageCodeContributors(graph.identity, available),
				};
				return {
					composition: compositionFor(composition),
					context: {
						view: null,
						settings: {},
						dataSources: null,
						target: contextTarget,
						contributors: base.contributors,
						route: { params: resolved.params },
						renderer:
							resolved.kind === "kernel-entity"
								? { kind: "kernel" as const, name: resolved.rendererName }
								: {
										kind: "plugin" as const,
										pluginId: resolved.plugin.id,
										exportName: resolved.exportName,
									},
					},
					identity:
						resolved.kind === "kernel-entity"
							? {
									...base,
									sourceHash: resolved.sourceHash,
									kind: "kernel-entity-page" as const,
									rendererName: resolved.rendererName,
									entitySchemaSlug: resolved.entity.entitySchemaSlug,
								}
							: {
									...base,
									kind: "plugin-page" as const,
									pluginId: resolved.plugin.id,
									exportName: resolved.exportName,
									contentHash: resolved.plugin.contentHash,
									installationId: resolved.plugin.installationId,
								},
				};
			});
			const matchingComposition = Effect.fn(function* (
				available: ReadonlyArray<DraftPlugin | AvailablePlugin>,
				graph: ResolvedClientPageGraph,
				identity: PreparedClientPage["identity"],
			) {
				if (
					graph.compositionKey !== identity.compositionKey ||
					!jsonValueEquals(
						clientPageCodeContributors(graph.identity, available),
						identity.contributors,
					)
				) {
					return null;
				}
				const composition = yield* compositions.find(graph);
				return composition?.compositionHash === identity.compositionHash ? composition : null;
			});
			const currentComposition = Effect.fn(function* (
				userId: CurrentUserValue["id"],
				identity: PreparedClientPage["identity"],
			) {
				const available = yield* listAvailable(userId);
				if (!operationTargetsCurrent(available, identity.operationTargets)) {
					return null;
				}
				const selection = yield* resolveSelection(userId, identity.target, available);
				if (selection.kind === "plugin-draft") {
					const { draft } = selection;
					if (
						identity.kind !== "plugin-draft" ||
						draft.plugin.id !== identity.pluginId ||
						draft.exportName !== identity.exportName ||
						draft.plugin.contentHash !== identity.contentHash
					) {
						return null;
					}
					return yield* matchingComposition(draft.plugins, draft.graph, identity);
				}
				if (selection.kind === "page-preview") {
					if (
						identity.kind !== "page-preview" ||
						!jsonValueEquals(pageIdentity(selection.renderer), pageIdentity(identity))
					) {
						return null;
					}
					return yield* matchingComposition(available, selection.renderer.graph, identity);
				}
				if (selection.kind === "saved-view") {
					const { prepared, renderer } = selection;
					if (
						identity.kind !== "kernel-saved-view" &&
						identity.kind !== "plugin-saved-view" &&
						identity.kind !== "page-saved-view"
					) {
						return null;
					}
					if (
						prepared.viewId !== identity.savedViewId ||
						prepared.view.revision !== identity.viewRevision
					) {
						return null;
					}
					if (
						renderer.kind === "kernel" &&
						(identity.kind !== "kernel-saved-view" ||
							renderer.kernel.name !== identity.rendererName ||
							renderer.kernel.sourceHash !== identity.sourceHash)
					) {
						return null;
					}
					if (
						renderer.kind === "plugin" &&
						(identity.kind !== "plugin-saved-view" ||
							renderer.plugin.id !== identity.pluginId ||
							renderer.plugin.contentHash !== identity.contentHash ||
							renderer.plugin.installationId !== identity.installationId ||
							renderer.exportName !== identity.exportName)
					) {
						return null;
					}
					if (
						renderer.kind === "page" &&
						(identity.kind !== "page-saved-view" ||
							!jsonValueEquals(pageIdentity(renderer), pageIdentity(identity)))
					) {
						return null;
					}
					return yield* matchingComposition(available, renderer.graph, identity);
				}
				const resolved = selection.page;
				if (resolved.kind === "kernel-entity") {
					if (
						identity.kind !== "kernel-entity-page" ||
						resolved.rendererName !== identity.rendererName ||
						resolved.sourceHash !== identity.sourceHash ||
						resolved.entity.entitySchemaSlug !== identity.entitySchemaSlug
					) {
						return null;
					}
				} else if (
					identity.kind !== "plugin-page" ||
					resolved.plugin.id !== identity.pluginId ||
					resolved.plugin.contentHash !== identity.contentHash ||
					resolved.plugin.installationId !== identity.installationId ||
					resolved.exportName !== identity.exportName
				) {
					return null;
				}
				return yield* matchingComposition(available, resolved.graph, identity);
			});
			const isIdentityCurrent = Effect.fn(function* (
				userId: CurrentUserValue["id"],
				identity: PreparedClientPage["identity"],
			) {
				return (yield* currentComposition(userId, identity)) !== null;
			});
			const document = Effect.fn("Pages.document")(function* (
				user: Pick<CurrentUserValue, "id">,
				identity: PreparedClientPage["identity"],
			) {
				const composition = yield* currentComposition(user.id, identity).pipe(
					Effect.catchTags({ ClientPagePreparationError: () => Effect.succeed(null) }),
				);
				if (!composition) {
					return yield* new ClientPageDocumentStale({
						reason: { code: "client-page-document-stale" },
					});
				}
				return yield* generateClientDocument(
					user.id,
					composition.compositionHash,
					composition.manifest,
				).pipe(
					Effect.provideService(ClientArtifactStore, artifactStore),
					Effect.provideService(ClientArtifactGrantService, artifactGrants),
				);
			});
			const publicationComposition = Effect.fn("Pages.publicationComposition")(function* (
				ownerUserId: UserId,
				reference: PublicationPageReference,
				frozen?: {
					readonly page: null | PublishedPage;
					readonly composition: CapturedClientPageComposition;
				},
			) {
				const available = (yield* listAvailable(ownerUserId)).filter(
					(plugin) => plugin.scope === "system",
				);
				if (frozen) {
					for (const contributor of frozen.composition.identity.contributors) {
						if (contributor.kind !== "plugin") {
							continue;
						}
						if (
							contributor.scope !== "system" ||
							!available.some(
								(plugin) =>
									plugin.id === contributor.pluginId &&
									plugin.packageId === contributor.packageId &&
									plugin.health === "ready",
							)
						) {
							return yield* new ClientPagePreparationError({
								reason: {
									code: "dependency-unavailable",
									reference: { scope: contributor.scope, packageId: contributor.packageId },
								},
							});
						}
					}
					const identity = frozen.composition.identity;
					const composition = yield* compositions.getOrMaterialize(
						clientPageGraphFromIdentity(identity),
						frozen.composition.runtimeEntries,
					);
					return {
						composition,
						page: frozen.page,
						capturedComposition: frozen.composition,
						contributors: clientPageCodeContributors(identity, available, false),
					};
				}
				const page =
					reference.kind === "page" ? yield* publishedPage(ownerUserId, reference.pageId) : null;
				const graph = page
					? yield* pageGraph(page, available)
					: yield* resolveKernelRendererGraph(available, kernelPublicationRenderer);
				const composition = yield* compositions.getOrMaterialize(graph);
				return {
					page,
					composition,
					contributors: clientPageCodeContributors(graph.identity, available),
					capturedComposition: { identity: graph.identity, runtimeEntries: image.runtime.entries },
				};
			});
			const preparePublication = Effect.fn("Pages.preparePublication")(function* (
				ownerUserId: UserId,
				reference: PublicationPageReference,
				frozen?: {
					readonly page: null | PublishedPage;
					readonly composition: CapturedClientPageComposition;
				},
			) {
				const { page, composition, contributors, capturedComposition } =
					yield* publicationComposition(ownerUserId, reference, frozen);
				return {
					page,
					contributors,
					capturedComposition,
					composition: compositionFor(composition),
					rendererName: kernelPublicationRenderer.name,
				};
			});
			const publicationDocument = Effect.fn("Pages.publicationDocument")(function* (
				ownerUserId: UserId,
				compositionHash: string,
				reference: PublicationPageReference,
				access: (hash: string) => Effect.Effect<string, DbError>,
				frozen?: {
					readonly page: null | PublishedPage;
					readonly composition: CapturedClientPageComposition;
				},
			) {
				const { composition } = yield* publicationComposition(ownerUserId, reference, frozen);
				if (composition.compositionHash !== compositionHash) {
					return null;
				}
				return yield* generateClientDocumentWithAccess(
					composition.compositionHash,
					composition.manifest,
					access,
				).pipe(Effect.provideService(ClientArtifactStore, artifactStore));
			});
			return {
				prepare,
				document,
				isIdentityCurrent,
				preparePublication,
				publicationDocument,
				retainPublicationComposition: (composition: CapturedClientPageComposition) =>
					artifactStore.retain(clientPageArtifactHashes(composition.identity)),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
