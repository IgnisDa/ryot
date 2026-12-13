import { pluginExportFileName } from "@ryot-io/contract/modules/plugins/contract";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import type { PluginPackageReference } from "@ryot-io/contract/modules/plugins/references";
import { PluginNotFoundError } from "@ryot-io/contract/modules/plugins/schemas";
import { PluginId, UserId } from "@ryot-io/contract/schema/brands";
import { writePluginArchive } from "@ryot-io/plugin-archive";
import { sql } from "drizzle-orm";
import { Context, DateTime, Duration, Effect, Layer } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { SignedTickets, ticketUrl } from "#platform/storage/signed-tickets";

import { PluginInstallationRepository } from "../installations/repository";
import { PluginRepository } from "../packages/repository";
import { PluginWorkspaceRepository } from "../workspaces/repository";

export const PLUGIN_EXPORT_TICKET_TTL = Duration.minutes(30);

const EXPORT_TICKET_PURPOSE = "plugin-export";

type PluginRevisionAddress = { readonly pluginId: PluginId; readonly contentHash: string };

export const pluginExportPath = (revision: PluginRevisionAddress) =>
	`/plugins/revisions/${encodeURIComponent(revision.pluginId)}/${encodeURIComponent(revision.contentHash)}/export`;

/** The active revision of the plugin a dependency reference names for the user: a system one or their own. */
export const activeDependencyRevision = (
	plugins: PluginRepository["Service"],
	userId: UserId,
	reference: PluginPackageReference,
) =>
	plugins.findActiveRevisionByPackageId({
		packageId: reference.packageId,
		ownerId: reference.scope === "system" ? null : userId,
	});

const notFound = (pluginId: PluginId) =>
	new PluginNotFoundError({ reason: { pluginId, code: "plugin-not-found" } });

export class PluginSources extends Context.Service<PluginSources>()(
	"@ryot-io/kernel-backend/modules/plugins/sources/service/PluginSources",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const plugins = yield* PluginRepository;
			const workspaces = yield* PluginWorkspaceRepository;
			const installations = yield* PluginInstallationRepository;
			const tickets = yield* SignedTickets;

			const findOwnedRevision = Effect.fnUntraced(function* (
				input: PluginRevisionAddress & { readonly ownerId: UserId },
			) {
				const revision = yield* plugins.findOwnedRevision(input);
				if (revision === null) {
					return yield* notFound(input.pluginId);
				}
				return revision;
			});

			/** A source-only archive of a stored revision of the owner's private plugin. */
			const exportArchive = Effect.fnUntraced(function* (
				input: PluginRevisionAddress & { readonly ownerId: UserId },
			) {
				const revision = yield* findOwnedRevision(input);
				const source = yield* plugins.loadSource(revision.sourceHash);
				return {
					packageId: revision.packageId,
					fileName: pluginExportFileName(revision.packageId),
					archive: yield* Effect.sync(() =>
						writePluginArchive({ source: source.files, ryotRelease: revision.ryotRelease }),
					),
				};
			});

			/**
			 * A short-lived URL, relative to the API, that downloads the archive of the owner's revision,
			 * and when its ticket expires.
			 */
			const exportUrl = Effect.fn("PluginSources.exportUrl")(function* (
				input: PluginRevisionAddress & { readonly userId: UserId },
			) {
				yield* findOwnedRevision({ ...input, ownerId: input.userId });
				const resource = `${input.pluginId}:${input.contentHash}`;
				const ticket = yield* tickets.issue(
					{ resource, subject: input.userId, purpose: EXPORT_TICKET_PURPOSE },
					PLUGIN_EXPORT_TICKET_TTL,
				);
				const claims = yield* tickets
					.verify(ticket, { resource, purpose: EXPORT_TICKET_PURPOSE })
					.pipe(Effect.orDie);
				return {
					url: ticketUrl(pluginExportPath(input), ticket),
					expiresAt: DateTime.makeUnsafe(claims.expiresAt * 1000),
				};
			});

			/** The archive of the revision for the ticket's subject, who must still own it. */
			const exportWithTicket = Effect.fn("PluginSources.exportWithTicket")(function* (
				input: PluginRevisionAddress & { readonly ticket: string },
			) {
				const claims = yield* tickets
					.verify(input.ticket, {
						purpose: EXPORT_TICKET_PURPOSE,
						resource: `${input.pluginId}:${input.contentHash}`,
					})
					.pipe(
						Effect.catchTag("SignedTicketInvalid", () => Effect.fail(notFound(input.pluginId))),
					);
				if (claims.subject === null) {
					return yield* notFound(input.pluginId);
				}
				return yield* exportArchive({ ...input, ownerId: UserId.make(claims.subject) });
			});

			/**
			 * The client exports, `client/` and `shared/` sources and source hash of the active revision of
			 * the plugin a dependency reference names for the user, or null when there is none.
			 */
			const dependency = Effect.fn("PluginSources.dependency")(function* (
				userId: UserId,
				reference: PluginPackageReference,
			) {
				const plugin = yield* activeDependencyRevision(plugins, userId, reference);
				return plugin === null
					? null
					: {
							exports: plugin.exports,
							sourceHash: plugin.sourceHash,
							files: yield* plugins.loadClientSource(plugin.sourceHash),
						};
			});

			/**
			 * What other plugins build on in an active manifest: its client exports, operations, declared
			 * queries and entity types, and its dependencies with the plugin each resolves to for the user.
			 */
			const api = Effect.fnUntraced(function* (userId: UserId, manifest: PluginManifest) {
				const resolved = yield* Effect.forEach(
					Object.entries(manifest.dependencies ?? {}),
					Effect.fnUntraced(function* ([alias, reference]) {
						const plugin = yield* activeDependencyRevision(plugins, userId, reference);
						return {
							alias,
							scope: reference.scope,
							packageId: reference.packageId,
							pluginId: plugin === null ? null : PluginId.make(plugin.pluginId),
						};
					}),
				);
				return {
					dependencies: resolved,
					entityTypes: manifest.entitySchemas.map(({ slug }) => slug),
					operations: manifest.operations.map(({ slug, auth, title }) => ({ slug, auth, title })),
					queries: Object.entries(manifest.queries ?? {}).map(([name, { title }]) => ({
						name,
						title,
					})),
					clientExports: Object.entries(manifest.client?.exports ?? {}).map(
						([name, { kind, entry }]) => ({ name, kind, entry }),
					),
				};
			});

			/**
			 * A plugin the user can read, in one repeatable-read snapshot: the user's own workspace with
			 * its draft's files, or an active system plugin installed for the user with its active
			 * source. Each comes with the
			 * `api` of its active revision, which a workspace's draft may differ from; a workspace whose
			 * active revision this release cannot read has none. Anything else answers `plugin-not-found`.
			 */
			const readable = Effect.fn("PluginSources.readable")(function* (
				userId: UserId,
				pluginId: string,
			) {
				return yield* session.transaction(
					Effect.gen(function* () {
						yield* session.run((db) =>
							db.execute(sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY`),
						);
						const [workspace] = yield* workspaces.summaries({ pluginId, ownerUserId: userId });
						if (workspace !== undefined) {
							const active =
								workspace.status === "active"
									? yield* plugins.findPrivateTargetForUser(workspace.pluginId, userId)
									: null;
							return {
								workspace,
								scope: "user" as const,
								files: yield* workspaces.readTree(workspace.pluginId),
								api:
									active === null || "unreadable" in active
										? null
										: {
												...(yield* api(userId, active.manifest)),
												draftDiffers: workspace.draftSourceHash !== workspace.activeSourceHash,
											},
							};
						}
						const system = yield* plugins.findActiveSystemPluginById(pluginId);
						const installed =
							system !== null &&
							(yield* installations.listForUser(userId)).some(
								(installation) => installation.pluginId === system.id,
							);
						if (system === null || !installed) {
							return yield* notFound(PluginId.make(pluginId));
						}
						const source = yield* plugins.findActiveSource(system.id);
						return {
							files: source.files,
							scope: "system" as const,
							packageId: system.packageId,
							pluginId: PluginId.make(system.id),
							name: system.manifest.metadata.name,
							api: yield* api(userId, system.manifest),
						};
					}),
				);
			});

			/** The active system plugins installed for the user, by package ID. */
			const installedSystem = Effect.fn("PluginSources.installedSystem")(function* (
				userId: UserId,
			) {
				const installed = new Set(
					(yield* installations.listForUser(userId)).map(({ pluginId }) => pluginId),
				);
				return (yield* plugins.listActiveSystemPlugins())
					.filter(({ id }) => installed.has(id))
					.map((plugin) => ({
						packageId: plugin.packageId,
						pluginId: PluginId.make(plugin.id),
						name: plugin.manifest.metadata.name,
					}));
			});

			return { readable, exportUrl, dependency, installedSystem, exportWithTicket };
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
