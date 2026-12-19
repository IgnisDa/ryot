import { expect } from "bun:test";

import { PluginNotFoundError } from "@ryot-io/contract/modules/plugins/schemas";
import { WORKSPACE_VERSION } from "@ryot-io/contract/modules/system/version";
import {
	PluginId,
	type PluginPackageId,
	pluginPackageSegments,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { fixtureManifest, testPluginPackageId } from "@ryot-io/contract/testing";
import { readPluginArchive } from "@ryot-io/plugin-archive";
import { pluginSourceHash } from "@ryot-io/plugin-archive/source";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Clock, DateTime, Duration, Effect, Layer, Redacted } from "effect";
import { TestClock } from "effect/testing";

import { DatabaseSession } from "#platform/db/session";
import { HmacSigner } from "#platform/storage/hmac-signer";
import { SignedTickets } from "#platform/storage/signed-tickets";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { PluginInstallationService } from "../installations/service";
import { privatePluginServiceLayer, recordedUploads } from "../installations/service.test-support";
import {
	installRevisionPackage,
	revisionClientPackage,
	revisionPackage,
} from "../packages/revision.test-support";
import { fixturePluginSource } from "../source.test-support";
import { PLUGIN_EXPORT_TICKET_TTL, pluginExportPath, PluginSources } from "./service";

const owner = UserId.make("owner");
const recipient = UserId.make("recipient");
const recordedRelease = "11.2.0";
const { upload, uploadArchive, layer: uploadsLayer } = recordedUploads("Exported");

const ticketsLayer = SignedTickets.layer.pipe(
	Layer.provide(HmacSigner.layer),
	Layer.provide(
		makeAppConfigLayer({ server: { adminAccessToken: Redacted.make("plugin-export-secret") } }),
	),
);

const install = (userId: UserId, uploadToken: string) =>
	Effect.flatMap(PluginInstallationService, (service) =>
		service.installPrivatePlugin({ userId, config: {}, uploadToken, approver: true }),
	);

const activeRevision = Effect.fnUntraced(function* (pluginId: string) {
	const session = yield* DatabaseSession;
	const [revision] = yield* session.run((db) =>
		db
			.select({
				sourceHash: tables.pluginRevision.sourceHash,
				contentHash: tables.pluginRevision.contentHash,
			})
			.from(tables.plugin)
			.innerJoin(
				tables.pluginRevision,
				eq(tables.pluginRevision.id, tables.plugin.activeRevisionId),
			)
			.where(eq(tables.plugin.id, pluginId)),
	);
	assert(revision);
	return revision;
});

const installUploaded = Effect.fnUntraced(function* (packageId: PluginPackageId) {
	const installed = yield* install(
		owner,
		upload({
			...fixtureManifest(packageId),
			hooks: [],
			scripts: [],
			entitySchemas: [],
			signalSchemas: [],
			relationshipSchemas: [],
			ryotRelease: recordedRelease,
		}),
	);
	assert(installed.status === "active");
	return {
		...(yield* activeRevision(installed.pluginId)),
		pluginId: PluginId.make(installed.pluginId),
	};
});

const ticketOf = (url: string) => {
	const ticket = new URL(url, "http://ryot.test").searchParams.get("ticket");
	assert(ticket);
	return ticket;
};

const encode = (text: string) => new TextEncoder().encode(text);

const exportThroughTicket = Effect.fnUntraced(function* (
	revision: { readonly pluginId: PluginId; readonly contentHash: string },
	userId: UserId,
) {
	const sources = yield* PluginSources;
	const { url } = yield* sources.exportUrl({ ...revision, userId });
	return yield* sources.exportWithTicket({ ...revision, ticket: ticketOf(url) });
});

const notFound = (pluginId: PluginId) =>
	new PluginNotFoundError({ reason: { pluginId, code: "plugin-not-found" } });

layer(
	PluginSources.layer.pipe(
		Layer.provideMerge(ticketsLayer),
		Layer.provideMerge(privatePluginServiceLayer(uploadsLayer)),
	),
)("plugin sources", (it) => {
	it.effect(
		"exports a revision's source with the release it recorded and no build cache",
		() =>
			Effect.gen(function* () {
				const packageId = testPluginPackageId();
				const revision = yield* installUploaded(packageId);
				const exported = yield* exportThroughTicket(revision, owner);
				const { name, publisher } = pluginPackageSegments(packageId);
				expect(exported.fileName).toBe(`${publisher}-${name}.zip`);

				const archive = yield* readPluginArchive(exported.archive, WORKSPACE_VERSION);
				expect(archive.cache).toBeUndefined();
				expect(archive.ryotRelease).toBe(recordedRelease);
				expect(archive.sourceHash).toBe(revision.sourceHash);
				expect(pluginSourceHash(archive.source)).toBe(revision.sourceHash);
			}),
		testTimeout,
	);

	it.effect(
		"installs an exported revision for another user from the same source",
		() =>
			Effect.gen(function* () {
				const revision = yield* installUploaded(testPluginPackageId());
				const exported = yield* exportThroughTicket(revision, owner);

				const installed = yield* install(recipient, uploadArchive(exported.archive));
				assert(installed.status === "active");
				const copy = yield* activeRevision(installed.pluginId);
				expect(installed.pluginId).not.toBe(revision.pluginId);
				expect(copy.sourceHash).toBe(revision.sourceHash);
			}),
		testTimeout,
	);

	it.effect(
		"answers the same not-found for revisions that are not the caller's own private plugin",
		() =>
			Effect.gen(function* () {
				const sources = yield* PluginSources;
				const revision = yield* installUploaded(testPluginPackageId());
				const system = yield* installRevisionPackage(revisionPackage("exported-system"));
				const systemId = PluginId.make(system.pluginId);
				for (const input of [
					{ ...revision, userId: recipient },
					{ ...revision, userId: owner, contentHash: "unknown" },
					{ userId: owner, pluginId: systemId, contentHash: "exported-system-v1" },
				]) {
					assertExitFails(yield* Effect.exit(sources.exportUrl(input)), notFound(input.pluginId));
				}
			}),
		testTimeout,
	);

	it.effect(
		"downloads only with an untampered ticket for the same revision",
		() =>
			Effect.gen(function* () {
				const sources = yield* PluginSources;
				const revision = yield* installUploaded(testPluginPackageId());
				const other = yield* installUploaded(testPluginPackageId());
				const { url } = yield* sources.exportUrl({ ...revision, userId: owner });
				expect(url.startsWith(`${pluginExportPath(revision)}?`)).toBe(true);
				const ticket = ticketOf(url);

				const tampered = ticket.replace(
					/"expiresAt":(\d+)/,
					(_, expiresAt: string) => `"expiresAt":${Number(expiresAt) + 60}`,
				);
				expect(tampered).not.toBe(ticket);
				for (const input of [
					{ ...revision, ticket: tampered },
					{ ...other, ticket },
					{ ...revision, ticket, contentHash: other.contentHash },
				]) {
					assertExitFails(
						yield* Effect.exit(sources.exportWithTicket(input)),
						notFound(input.pluginId),
					);
				}
				const exported = yield* sources.exportWithTicket({ ...revision, ticket });
				expect((yield* readPluginArchive(exported.archive, WORKSPACE_VERSION)).sourceHash).toBe(
					revision.sourceHash,
				);
			}),
		testTimeout,
	);

	it.effect(
		"downloads with a ticket until the export ticket lifetime ends",
		() =>
			Effect.gen(function* () {
				const sources = yield* PluginSources;
				const revision = yield* installUploaded(testPluginPackageId());
				const issuedAt = yield* Clock.currentTimeMillis;
				const exported = yield* sources.exportUrl({ ...revision, userId: owner });
				const ticket = ticketOf(exported.url);
				const lifetime = Duration.toMillis(PLUGIN_EXPORT_TICKET_TTL);
				expect(DateTime.toEpochMillis(exported.expiresAt)).toBe(
					Math.floor(issuedAt / 1000) * 1000 + lifetime,
				);

				yield* TestClock.adjust(lifetime - 1000);
				yield* sources.exportWithTicket({ ...revision, ticket });
				yield* TestClock.adjust(1000);
				assertExitFails(
					yield* Effect.exit(sources.exportWithTicket({ ...revision, ticket })),
					notFound(revision.pluginId),
				);
			}),
		testTimeout,
	);

	it.effect(
		"resolves dependencies from system plugins and the user's own private plugins",
		() =>
			Effect.gen(function* () {
				const sources = yield* PluginSources;
				const files = {
					"shared/messages/en.json": encode("{}\n"),
					"backend/library.ts": encode("export {};\n"),
					"manifest/plugin.ts": encode("export default {};\n"),
					"client/card.tsx": encode("export default () => null;\n"),
				};
				const systemPackageId = testPluginPackageId();
				const card = {
					entry: "client/card.tsx",
					kind: "component" as const,
					automaticEntityPresentations: false,
				};
				yield* installRevisionPackage(
					revisionClientPackage(
						{
							...revisionPackage("library", "v1", undefined, systemPackageId),
							source: { files, hash: pluginSourceHash(files) },
						},
						{ homeView: null, exports: { card } },
					),
				);
				const privatePackageId = testPluginPackageId();
				yield* installRevisionPackage(
					revisionPackage("notes", "v1", undefined, privatePackageId),
					owner,
				);
				const notes = { scope: "user", packageId: privatePackageId } as const;
				const library = { scope: "system", packageId: systemPackageId } as const;
				const missing = { scope: "user", packageId: testPluginPackageId() } as const;
				const librarySource = {
					exports: { card },
					sourceHash: pluginSourceHash(files),
					files: {
						"client/card.tsx": files["client/card.tsx"],
						"shared/messages/en.json": files["shared/messages/en.json"],
					},
				};

				expect(yield* sources.dependency(owner, library)).toEqual(librarySource);
				expect(yield* sources.dependency(owner, notes)).toEqual({
					files: {},
					exports: {},
					sourceHash: fixturePluginSource.hash,
				});
				expect(yield* sources.dependency(owner, missing)).toBeNull();
				expect(yield* sources.dependency(recipient, library)).toEqual(librarySource);
				expect(yield* sources.dependency(recipient, notes)).toBeNull();
			}),
		testTimeout,
	);

	it.effect(
		"reads the user's own plugin with its dependencies resolved, and another user's as an unknown one",
		() =>
			Effect.gen(function* () {
				const sources = yield* PluginSources;
				const installations = yield* PluginInstallationService;
				const libraryPackageId = testPluginPackageId();
				const library = yield* installRevisionPackage(
					revisionPackage("library", "v1", undefined, libraryPackageId),
				);
				const packageId = testPluginPackageId();
				const token = upload({
					...fixtureManifest(packageId),
					hooks: [],
					scripts: [],
					entitySchemas: [],
					signalSchemas: [],
					relationshipSchemas: [],
					dependencies: { library: { scope: "system", packageId: libraryPackageId } },
				});
				const { review } = yield* installations.inspectPrivatePlugin({
					userId: owner,
					uploadToken: token,
				});
				const installed = yield* installations.installPrivatePlugin({
					config: {},
					userId: owner,
					approver: true,
					uploadToken: token,
					approved: { impact: review.impact, changes: review.changes },
				});
				assert(installed.status === "active");
				const pluginId = PluginId.make(installed.pluginId);

				const readable = yield* sources.readable(owner, pluginId);
				assert(readable.scope === "user");
				expect(readable.api).toEqual({
					queries: [],
					operations: [],
					entityTypes: [],
					clientExports: [],
					draftDiffers: false,
					dependencies: [
						{
							scope: "system",
							alias: "library",
							packageId: libraryPackageId,
							pluginId: PluginId.make(library.pluginId),
						},
					],
				});
				assertExitFails(
					yield* Effect.exit(sources.readable(recipient, pluginId)),
					notFound(pluginId),
				);
			}),
		testTimeout,
	);

	it.effect(
		"reads and lists only the system plugins installed for the user",
		() =>
			Effect.gen(function* () {
				const sources = yield* PluginSources;
				const system = yield* installRevisionPackage(revisionPackage("installed-system"));
				const pluginId = PluginId.make(system.pluginId);

				const readable = yield* sources.readable(owner, pluginId);
				assert(readable.scope === "system");
				expect(readable.pluginId).toBe(pluginId);
				expect(
					(yield* sources.installedSystem(owner)).some((plugin) => plugin.pluginId === pluginId),
				).toBe(true);
				assertExitFails(
					yield* Effect.exit(sources.readable(recipient, pluginId)),
					notFound(pluginId),
				);
				expect(
					(yield* sources.installedSystem(recipient)).some(
						(plugin) => plugin.pluginId === pluginId,
					),
				).toBe(false);
			}),
		testTimeout,
	);
});
