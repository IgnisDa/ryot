import { expect } from "bun:test";

import type { PublicationPageReference } from "@ryot-io/contract/modules/publications/schemas";
import type { PluginRyotQLDocument } from "@ryot-io/contract/modules/ryotql/authored";
import type { RyotQLResponse } from "@ryot-io/contract/modules/ryotql/language";
import {
	PluginId,
	type PluginPackageId,
	type PublicationId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { defaultUserPreferences } from "@ryot-io/contract/schema/user-preferences";
import {
	emptySandboxExecutionMetadata,
	manifestCatalogs,
	testPluginPackageId,
} from "@ryot-io/contract/testing";
import {
	ascending,
	column,
	concat,
	document,
	field,
	jsonPath,
	literal,
	rows,
	table,
} from "@ryot-io/ryotql";
import { PAGE_BUDGET_BYTES } from "@ryot-io/ryotql/paging";
import { assert } from "@ryot-io/testing/assert";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { jsonByteLength } from "@ryot-io/ts-utils/json";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { layer } from "@voila.dev/effect-bun-test";
import { eq } from "drizzle-orm";
import { Context, DateTime, Effect, Layer, Ref } from "effect";

import { ManagedAssetsService } from "#modules/assets/storage/managed-assets";
import { referencedAssetLocators } from "#modules/assets/storage/references.test-support";
import { EntitiesRepository } from "#modules/entities/repository";
import { runtimeImagePagesLayer } from "#modules/pages/preparation/service.test-support";
import {
	installRevisionPackage,
	revisionClientPackage,
	revisionDatabaseLayer,
	revisionPackage,
	revisionScripts,
} from "#modules/plugins/packages/revision.test-support";
import { ComputedQueries, type ComputedQueryRun } from "#modules/ryotql/computed";
import { RyotQLService } from "#modules/ryotql/service";
import { SavedViewsRepository } from "#modules/saved-views/repository";
import { DatabaseSession } from "#platform/db/session";
import { entitlementsLayer } from "#platform/entitlements.test-support";
import { TransientValues } from "#platform/transient-values";
import * as tables from "#schema/tables/combined";
import { makeAppConfigLayer } from "#testing/effect";

import { PublicationArtifactGrantsLive } from "./layer";
import { PublicationVisitLimits } from "./limits";
import { PublicationsRepository } from "./repository";
import { PublicationRuntime } from "./runtime";
import { PublicationsService } from "./service";
import { PublicationSessions } from "./sessions";
import { PublicationVisitsService } from "./visits";

const owner = { id: UserId.make("owner"), preferences: defaultUserPreferences };
const recipient = { id: UserId.make("recipient"), preferences: defaultUserPreferences };
const subject = table("entity", "subject");

const pageExport = (automaticEntityPresentations = false) => ({
	kind: "page" as const,
	entry: "client/home.tsx",
	automaticEntityPresentations,
	settingsSchema: { fields: {} },
});

const dated = {
	title: "Dated",
	kind: "document",
	description: "Dated",
	document: {
		...document({ items: rows(subject, { fields: [field("name", column(subject, "name"))] }) }),
		parameters: {
			fields: {
				year: {
					type: "integer",
					description: "Year",
					label: { key: "board.year" },
					validation: { required: true },
				},
			},
		},
	},
} as const;
const browsed = {
	kind: "document",
	title: "Browsed",
	description: "Browsed",
	document: {
		...document({ items: rows(subject, { fields: [field("name", column(subject, "name"))] }) }),
		controls: {
			sort: {
				kind: "browse",
				alias: "subject",
				schemas: [{ slug: "root", owner: { kind: "kernel" } }],
			},
		},
	},
} as const;

const boardPackageId = testPluginPackageId();
const libPackageId = testPluginPackageId();
const board = (version: string, label: string) => {
	const value = revisionClientPackage(
		revisionPackage("board", version, "board-entity", boardPackageId),
		{ homeView: null, routes: { "/": "home" }, exports: { home: pageExport(true) } },
		{
			dependencies: { lib: { scope: "user", packageId: libPackageId } },
			queries: {
				dated,
				browsed,
				"names.items": {
					title: "Dotted",
					kind: "document",
					description: "Dotted",
					document: document({
						items: rows(subject, { fields: [field("dotted", column(subject, "name"))] }),
					}),
				},
				names: {
					title: "Names",
					kind: "document",
					description: "Names",
					document: document({
						items: rows(subject, {
							orderBy: [ascending(column(subject, "name"))],
							fields: [field("name", concat(literal(label), column(subject, "name")))],
						}),
					}),
				},
			},
		},
	);
	return {
		...value,
		catalogs: manifestCatalogs(value.manifest, {
			[value.manifest.metadata.name.key]: `${label}Board`,
		}),
	};
};
const lib = revisionClientPackage(revisionPackage("lib", "v1", "lib-entity", libPackageId), {
	homeView: null,
	exports: {
		widget: { kind: "component", entry: "client/widget.tsx", automaticEntityPresentations: false },
	},
});
const notes = (packageId: PluginPackageId) =>
	revisionClientPackage(
		revisionPackage("notes", "v1", "notes-entity", packageId),
		{
			homeView: null,
			routes: { "/": "home" },
			entities: { "notes-entity": { gridPresentation: "card" } },
			exports: {
				home: pageExport(),
				card: {
					kind: "presentation",
					entry: "client/card.tsx",
					automaticEntityPresentations: false,
				},
			},
		},
		{
			queries: {
				secret: {
					title: "Secret",
					kind: "document",
					description: "Secret",
					document: document({
						items: rows(subject, { fields: [field("secret", column(subject, "name"))] }),
					}),
				},
			},
		},
	);

const boardPage = {
	path: "/",
	scope: "user",
	kind: "plugin-route",
	packageId: boardPackageId,
} as const;
const details = (page: PublicationPageReference, mode: "live" | "snapshot") => ({
	page,
	mode,
	icon: "board",
	arguments: {},
	title: "Board",
	description: null,
	showOwnerName: false,
	visitorParameters: [],
});

class ComputedRuns extends Context.Service<
	ComputedRuns,
	Ref.Ref<ReadonlyArray<ComputedQueryRun>>
>()("@ryot-io/kernel-backend/modules/publications/plugin-routes.integration.test/ComputedRuns") {}

const wideTallies = Array.from({ length: 400 }, (_, index) => ({
	name: `${index}`.padEnd(4096, "x"),
}));

const computedQueriesLayer = Layer.effect(
	ComputedQueries,
	Effect.map(ComputedRuns, (runs) =>
		ComputedQueries.of({
			run: (run) =>
				Ref.update(runs, (all) => [...all, run]).pipe(
					Effect.as({
						tallies: run.scriptSlug.startsWith("wide-") ? wideTallies : [{ name: "Alpha" }],
					}),
				),
		}),
	),
);

const services = Layer.mergeAll(PublicationsService.layer, PublicationVisitsService.layer).pipe(
	Layer.provideMerge(PublicationRuntime.layer),
	Layer.provideMerge(runtimeImagePagesLayer),
	Layer.provideMerge(
		Layer.mergeAll(
			RyotQLService.layer.pipe(Layer.provide(computedQueriesLayer)),
			SavedViewsRepository.layer,
			EntitiesRepository.layer,
			PublicationsRepository.layer,
			PublicationVisitLimits.layer,
			PublicationArtifactGrantsLive,
			entitlementsLayer(Effect.succeed(["pro"])),
			PublicationSessions.layer.pipe(Layer.provide(TransientValues.layer)),
			Layer.succeed(ManagedAssetsService, {
				listManagedAssetsForOwner: () => Effect.die("unused"),
				verifyManagedAssetOwnership: () => Effect.die("unused"),
				cleanupStagedPermanentAsset: () => Effect.die("unused"),
				stageContentAddressedPermanentAsset: () => Effect.die("unused"),
				registerManagedAssetInLockedTransaction: () => Effect.die("unused"),
				resolveDownloads: (_owner, locators) =>
					Effect.succeed(
						locators.map((asset) => ({
							asset,
							expiresAt: "2099-01-01T00:00:00.000Z",
							downloadUrl: `https://assets.test/${asset.key}`,
						})),
					),
			}),
		),
	),
	Layer.provideMerge(TransientValues.layer),
	Layer.provideMerge(Layer.effect(ComputedRuns, Ref.make<ReadonlyArray<ComputedQueryRun>>([]))),
	Layer.provideMerge(makeAppConfigLayer()),
	Layer.provideMerge(revisionDatabaseLayer),
);

const seed = Effect.gen(function* () {
	yield* (yield* DatabaseSession).run((db) =>
		Effect.gen(function* () {
			yield* db
				.insert(tables.definitionEntitySchema)
				.values({
					icon: "box",
					position: 0,
					slug: "root",
					mergeIdentityProperties: [],
					propertiesSchema: { fields: {} },
					name: { key: "test.root", namespace: "kernel" },
				});
			yield* db.insert(tables.entity).values([
				{ id: "a", name: "Alpha", userId: owner.id, entitySchemaSlug: "root" },
				{ id: "b", name: "Beta", userId: owner.id, entitySchemaSlug: "root" },
			]);
		}),
	);
	yield* installRevisionPackage(lib, owner.id);
	const notesPlugin = yield* installRevisionPackage(notes(testPluginPackageId()), owner.id);
	const boardPlugin = yield* installRevisionPackage(board("v1", "First "), owner.id);
	return { boardPlugin, notesPlugin };
});

const visitorOf = (publicationId: PublicationId) =>
	Effect.gen(function* () {
		const publications = yield* PublicationsService;
		const visits = yield* PublicationVisitsService;
		const link = yield* publications.createLink(owner, {
			publicationId,
			expiresAt: null,
			label: "Friends",
		});
		const session = yield* visits.exchange({
			publicationId,
			secret: link.secret,
			visitorAddress: "1.1.1.1",
		});
		return yield* visits.authenticate(session.sessionToken);
	});

const names = (response: RyotQLResponse) => {
	const items = response.data["items"];
	assert(items?.type === "rows");
	return items.items.map((item) => item["name"]);
};

const pluginContributors = (
	page: Effect.Success<ReturnType<PublicationVisitsService["Service"]["page"]>>,
) =>
	page.context.contributors.flatMap((contributor) =>
		contributor.kind === "plugin" ? [[contributor.pluginId, contributor.revisionId]] : [],
	);

const pluginIds = (page: Effect.Success<ReturnType<PublicationVisitsService["Service"]["page"]>>) =>
	page.context.contributors
		.flatMap((contributor) => (contributor.kind === "plugin" ? [contributor.pluginId] : []))
		.sort(compareCodeUnits);

const boardName = (
	page: Effect.Success<ReturnType<PublicationVisitsService["Service"]["page"]>>,
	pluginId: string,
) => page.catalogs[pluginId]?.["en"]?.["test.fixture"];

layer(services)((test) => {
	test.effect(
		"shares a private plugin route live and as a snapshot",
		() =>
			Effect.gen(function* () {
				const { boardPlugin, notesPlugin } = yield* seed;
				const publications = yield* PublicationsService;
				const visits = yield* PublicationVisitsService;
				const live = yield* visitorOf(
					(yield* publications.create(owner, details(boardPage, "live"))).publicationId,
				);
				const snapshot = yield* visitorOf(
					(yield* publications.create(owner, details(boardPage, "snapshot"))).publicationId,
				);

				const livePage = yield* visits.page(live);
				expect(livePage.context.renderer).toEqual({
					kind: "plugin",
					exportName: "home",
					pluginId: boardPlugin.pluginId,
				});
				expect(pluginContributors(livePage).map(([pluginId]) => pluginId)).not.toContain(
					notesPlugin.pluginId,
				);
				expect(Object.keys(livePage.catalogs).sort(compareCodeUnits)).toEqual(pluginIds(livePage));
				expect(boardName(livePage, boardPlugin.pluginId)).toEqual([
					{ type: 0, value: "First Board" },
				]);
				expect(pluginContributors(livePage)).toContainEqual([
					boardPlugin.pluginId,
					boardPlugin.revisionId,
				]);
				expect((yield* visits.document(live, livePage.composition.hash)).metadata.hash).toBe(
					livePage.composition.hash,
				);
				expect(names(yield* visits.query(live, { query: "names" }))).toEqual([
					"First Alpha",
					"First Beta",
				]);
				expect(names(yield* visits.query(snapshot, { query: "names" }))).toEqual([
					"First Alpha",
					"First Beta",
				]);

				const next = yield* installRevisionPackage(board("v2", "Second "), owner.id);
				expect(next.revisionId).not.toBe(boardPlugin.revisionId);
				const nextLivePage = yield* visits.page(live);
				expect(pluginContributors(nextLivePage)).toContainEqual([
					boardPlugin.pluginId,
					next.revisionId,
				]);
				expect(boardName(nextLivePage, boardPlugin.pluginId)).toEqual([
					{ type: 0, value: "Second Board" },
				]);
				expect(names(yield* visits.query(live, { query: "names" }))).toEqual([
					"Second Alpha",
					"Second Beta",
				]);
				const snapshotPage = yield* visits.page(snapshot);
				expect(pluginContributors(snapshotPage)).toContainEqual([
					boardPlugin.pluginId,
					boardPlugin.revisionId,
				]);
				expect(Object.keys(snapshotPage.catalogs).sort(compareCodeUnits)).toEqual(
					pluginIds(snapshotPage),
				);
				expect(boardName(snapshotPage, boardPlugin.pluginId)).toEqual([
					{ type: 0, value: "First Board" },
				]);
				expect(names(yield* visits.query(snapshot, { query: "names" }))).toEqual([
					"First Alpha",
					"First Beta",
				]);
			}),
		testTimeout,
	);
});

layer(services)((test) => {
	test.effect(
		"runs only the published plugin's manifest queries for visitors",
		() =>
			Effect.gen(function* () {
				const { notesPlugin } = yield* seed;
				const publications = yield* PublicationsService;
				const visits = yield* PublicationVisitsService;
				const libPlugin = (yield* (yield* DatabaseSession).run((db) =>
					db
						.select({ id: tables.plugin.id })
						.from(tables.plugin)
						.where(eq(tables.plugin.packageId, libPackageId)),
				))[0];
				assert(libPlugin);
				for (const mode of ["live", "snapshot"] as const) {
					const visitor = yield* visitorOf(
						(yield* publications.create(owner, details(boardPage, mode))).publicationId,
					);
					const page = yield* visits.page(visitor);
					expect(pluginContributors(page).map(([pluginId]) => pluginId)).toContain(libPlugin.id);
					expect(pluginContributors(page).map(([pluginId]) => pluginId)).not.toContain(
						notesPlugin.pluginId,
					);
					const dotted = (yield* visits.query(visitor, { query: "names.items" })).data["items"];
					assert(dotted?.type === "rows");
					expect(Object.keys(dotted.items[0] ?? {})).toContain("dotted");
					for (const query of ["secret", "items", "notes.secret", "dated", "browsed"]) {
						expect(yield* visits.query(visitor, { query }).pipe(Effect.flip)).toMatchObject({
							_tag: "RyotQLBadRequest",
						});
						expect(yield* visits.describe(visitor, query).pipe(Effect.flip)).toMatchObject({
							_tag: "RyotQLBadRequest",
						});
					}
				}
			}),
		testTimeout,
	);
});

layer(services)((test) => {
	test.effect(
		"reports a removed plugin, an unregistered path, another user's plugin and unreadable queries",
		() =>
			Effect.gen(function* () {
				const { boardPlugin } = yield* seed;
				const publications = yield* PublicationsService;
				const visits = yield* PublicationVisitsService;
				const stranger = yield* installRevisionPackage(notes(testPluginPackageId()), recipient.id);
				const [strangerPlugin] = yield* (yield* DatabaseSession).run((db) =>
					db
						.select({ packageId: tables.plugin.packageId })
						.from(tables.plugin)
						.where(eq(tables.plugin.id, stranger.pluginId)),
				);
				assert(strangerPlugin);
				for (const page of [
					{ ...boardPage, path: "/missing" },
					{ ...boardPage, packageId: strangerPlugin.packageId },
				]) {
					expect(
						yield* publications.create(owner, details(page, "live")).pipe(Effect.flip),
					).toMatchObject({ reason: { code: "page-unavailable" } });
				}
				const ledgerPackageId = testPluginPackageId();
				yield* installRevisionPackage(
					revisionClientPackage(
						revisionPackage("ledger", "v1", "ledger-entity", ledgerPackageId),
						{ homeView: null, routes: { "/": "home" }, exports: { home: pageExport() } },
						{ queries: { dated, browsed } },
					),
					owner.id,
				);
				expect(
					yield* publications
						.create(owner, details({ ...boardPage, packageId: ledgerPackageId }, "live"))
						.pipe(Effect.flip),
				).toMatchObject({ reason: { code: "source-unavailable" } });

				const visitors = [
					yield* visitorOf(
						(yield* publications.create(owner, details(boardPage, "live"))).publicationId,
					),
					yield* visitorOf(
						(yield* publications.create(owner, details(boardPage, "snapshot"))).publicationId,
					),
				];
				yield* (yield* DatabaseSession).run((db) =>
					db
						.delete(tables.pluginInstallation)
						.where(eq(tables.pluginInstallation.pluginId, boardPlugin.pluginId)),
				);
				for (const visitor of visitors) {
					expect(yield* visits.page(visitor).pipe(Effect.flip)).toMatchObject({
						reason: { code: "page-unavailable" },
					});
				}
			}),
		testTimeout,
	);
});

const counterPackageId = testPluginPackageId();
const counter = () => {
	const value = revisionClientPackage(
		revisionPackage("counter", "v1", "counter-entity", counterPackageId),
		{ homeView: null, routes: { "/": "home" }, exports: { home: pageExport() } },
		{
			queries: {
				tally: {
					kind: "script",
					title: "Tally",
					scriptSlug: "tally",
					description: "Tally",
					parameters: dated.document.parameters,
					result: {
						tallies: {
							type: "object",
							required: ["name"],
							additionalProperties: false,
							properties: { name: { type: "string" } },
						},
					},
				},
			},
		},
	);
	const manifest = {
		...value.manifest,
		scripts: [
			...value.manifest.scripts,
			{
				...emptySandboxExecutionMetadata,
				kind: "query",
				slug: "tally",
				name: "Tally",
				capabilities: ["executeRyotql"],
				entry: "backend/tally.sandbox.ts",
			} as const,
		],
	};
	return {
		...value,
		manifest,
		recordedManifest: manifest,
		scripts: revisionScripts(manifest, "v1"),
	};
};

const widePackageId = testPluginPackageId();
const tallyResult = {
	tallies: {
		type: "object",
		required: ["name"],
		additionalProperties: false,
		properties: { name: { type: "string" } },
	},
} as const;
const wide = () => {
	const queries = ["first", "second"];
	const value = revisionClientPackage(
		revisionPackage("wide", "v1", "wide-entity", widePackageId),
		{ homeView: null, routes: { "/": "home" }, exports: { home: pageExport() } },
		{
			queries: Object.fromEntries(
				queries.map((name) => [
					name,
					{
						title: name,
						kind: "script",
						description: name,
						result: tallyResult,
						scriptSlug: `wide-${name}`,
						parameters: { fields: {} },
					} as const,
				]),
			),
		},
	);
	const manifest = {
		...value.manifest,
		scripts: [
			...value.manifest.scripts,
			...queries.map((name) =>
				Object.assign({}, emptySandboxExecutionMetadata, {
					name,
					kind: "query",
					slug: `wide-${name}`,
					capabilities: ["executeRyotql"],
					entry: `backend/${name}.sandbox.ts`,
				} as const),
			),
		],
	};
	return {
		...value,
		manifest,
		recordedManifest: manifest,
		scripts: revisionScripts(manifest, "v1"),
	};
};

layer(services)((test) => {
	test.effect(
		"fits a snapshot's script results in the publication budget, read at one clock",
		() =>
			Effect.gen(function* () {
				yield* installRevisionPackage(wide(), owner.id);
				const { publicationId } = yield* (yield* PublicationsService).create(
					owner,
					details({ ...boardPage, packageId: widePackageId }, "snapshot"),
				);
				const stored = yield* (yield* PublicationsRepository).findOwned(owner.id, publicationId);
				const snapshot = stored?.snapshot;
				assert(snapshot);
				expect(jsonByteLength(snapshot.result)).toBeLessThanOrEqual(PAGE_BUDGET_BYTES.publication);
				const results = Object.values(snapshot.result.data);
				expect(results).toHaveLength(2);
				for (const result of results) {
					assert(result.type === "rows");
					expect(result.items.length).toBeGreaterThan(0);
					expect(result.pageInfo.hasMore).toBe(true);
				}
				const now = snapshot.result.execution?.now;
				assert(now !== undefined);
				const runs = yield* Ref.get(yield* ComputedRuns);
				expect(runs.map((run) => DateTime.toEpochMillis(run.startedAt))).toEqual([now, now]);
			}),
		testTimeout,
	);
});

layer(services)((test) => {
	test.effect(
		"computes a published plugin's script queries once at capture and for each live read",
		() =>
			Effect.gen(function* () {
				const { notesPlugin } = yield* seed;
				const counterPlugin = yield* installRevisionPackage(counter(), owner.id);
				const publications = yield* PublicationsService;
				const visits = yield* PublicationVisitsService;
				const runs = yield* ComputedRuns;
				const published = (mode: "live" | "snapshot") =>
					Effect.flatMap(
						publications.create(owner, {
							...details({ ...boardPage, packageId: counterPackageId }, mode),
							arguments: { year: 2024 },
						}),
						({ publicationId }) => visitorOf(publicationId),
					);
				const snapshot = yield* published("snapshot");
				const [captured, ...others] = yield* Ref.get(runs);
				expect(others).toEqual([]);
				expect(captured).toMatchObject({
					scriptSlug: "tally",
					arguments: { year: 2024 },
					subject: { userId: owner.id, type: "publication-visitor" },
					pin: {
						draft: false,
						pluginId: counterPlugin.pluginId,
						revisionId: counterPlugin.revisionId,
					},
				});
				for (const _ of [1, 2]) {
					expect((yield* visits.query(snapshot, { query: "tally" })).data["tallies"]).toMatchObject(
						{ items: [{ name: "Alpha" }] },
					);
				}
				expect(yield* Ref.get(runs)).toHaveLength(1);
				expect(
					yield* visits
						.query(snapshot, { query: "tally", pages: { tallies: { limit: 1 } } })
						.pipe(Effect.flip),
				).toMatchObject({ _tag: "RyotQLBadRequest" });

				const live = yield* published("live");
				expect(yield* Ref.get(runs)).toHaveLength(1);
				expect(
					(yield* visits.query(live, { query: "tally", pages: { tallies: { limit: 1 } } })).data[
						"tallies"
					],
				).toMatchObject({ items: [{ name: "Alpha" }], pageInfo: { limit: 1, hasMore: false } });
				const liveRun = (yield* Ref.get(runs))[1];
				assert(liveRun?.subject.type === "publication-visitor");
				expect(liveRun.arguments).toEqual({ year: 2024 });
				expect(liveRun.subject.plugins).toContain(counterPlugin.pluginId);
				expect(liveRun.subject.plugins).not.toContain(notesPlugin.pluginId);
				expect(Object.keys((yield* visits.describe(live, "tally")).parameters.fields)).toEqual([
					"year",
				]);
				expect(
					yield* visits.query(live, { sort: "name", query: "tally" }).pipe(Effect.flip),
				).toMatchObject({ _tag: "RyotQLBadRequest" });
				expect(
					yield* visits
						.query(live, { query: "tally", arguments: { year: 2025 } })
						.pipe(Effect.flip),
				).toMatchObject({ _tag: "RyotQLBadRequest" });
			}),
		testTimeout,
	);
});

const galleryPackageId = testPluginPackageId();
const galleryPage = { ...boardPage, packageId: galleryPackageId };
const installGallery = (name: string, value: ReturnType<typeof field>) =>
	installRevisionPackage(
		revisionClientPackage(
			revisionPackage("gallery", "v1", "gallery-entity", galleryPackageId),
			{ homeView: null, routes: { "/": "home" }, exports: { home: pageExport() } },
			{
				queries: {
					[name]: {
						title: name,
						kind: "document",
						description: name,
						document: document({ items: rows(subject, { fields: [value] }) }),
					},
				},
			},
		),
		owner.id,
	);

const previewOf = (publicationId: PublicationId) =>
	Effect.gen(function* () {
		const preview = yield* (yield* PublicationsService).preview(owner, publicationId);
		return yield* (yield* PublicationVisitsService).authenticate(preview.sessionToken);
	});

const setProperties = (properties: Record<string, unknown>) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db.update(tables.entity).set({ properties }).where(eq(tables.entity.id, "a")),
		),
	);

layer(services)((test) => {
	test.effect(
		"authorizes only successful result locators and retains snapshot assets",
		() =>
			Effect.gen(function* () {
				yield* seed;
				yield* installGallery(
					"covers",
					field("cover", jsonPath(column(subject, "properties"), "cover")),
				);
				const publications = yield* PublicationsService;
				const visits = yield* PublicationVisitsService;
				const locator = { type: "local" as const, key: "permanent/cover.png" };
				const guessed = { type: "local" as const, key: "permanent/secret.png" };
				yield* setProperties({ cover: locator, hidden: guessed });
				const input = details(galleryPage, "live");
				const live = yield* publications.create(owner, input);
				const principal = yield* previewOf(live.publicationId);
				expect(yield* visits.resolveAssets(principal, [locator, guessed])).toEqual([]);
				yield* visits.query(principal, { query: "covers" });
				expect(yield* visits.resolveAssets(principal, [locator, guessed])).toMatchObject([
					{ asset: locator },
				]);
				const other = yield* previewOf(live.publicationId);
				expect(yield* visits.resolveAssets(other, [locator])).toEqual([]);
				yield* publications.republish(owner, { ...input, publicationId: live.publicationId });
				expect(yield* visits.resolveAssets(principal, [locator])).toEqual([]);

				const snapshot = yield* publications.create(owner, details(galleryPage, "snapshot"));
				const frozen = yield* previewOf(snapshot.publicationId);
				yield* setProperties({});
				expect(yield* visits.resolveAssets(frozen, [locator, guessed])).toMatchObject([
					{ asset: locator },
				]);
				expect(yield* referencedAssetLocators(owner.id, [locator, guessed])).toEqual([locator]);
			}),
		testTimeout,
	);
});

layer(services)((test) => {
	test.effect(
		"rejects a capture with a row beyond the page budget without replacing the prior snapshot",
		() =>
			Effect.gen(function* () {
				yield* seed;
				yield* installGallery("properties", field("properties", column(subject, "properties")));
				const publications = yield* PublicationsService;
				const visits = yield* PublicationVisitsService;
				const input = details(galleryPage, "snapshot");
				const published = yield* publications.create(owner, input);
				const principal = yield* previewOf(published.publicationId);
				const before = yield* visits.query(principal, { query: "properties" });
				yield* setProperties({ payload: "x".repeat(2100 * 1024) });
				expect(
					yield* publications
						.republish(owner, { ...input, publicationId: published.publicationId })
						.pipe(Effect.flip),
				).toMatchObject({ reason: { code: "source-unavailable" } });
				expect(yield* visits.query(principal, { query: "properties" })).toEqual(before);
			}),
		testTimeout,
	);
});

const packageIdOf = (pluginId: string) =>
	Effect.gen(function* () {
		const [row] = yield* (yield* DatabaseSession).run((db) =>
			db
				.select({ packageId: tables.plugin.packageId })
				.from(tables.plugin)
				.where(eq(tables.plugin.id, pluginId)),
		);
		assert(row);
		return row.packageId;
	});

const owned = (id: string, name: string, slug: string, pluginId: string) => ({
	id,
	name,
	userId: owner.id,
	entitySchemaSlug: slug,
	entitySchemaPluginId: pluginId,
});

layer(services)((test) => {
	test.effect(
		"reads no data or code of the owner's unrelated private plugins",
		() =>
			Effect.gen(function* () {
				const { boardPlugin, notesPlugin } = yield* seed;
				const publications = yield* PublicationsService;
				const visits = yield* PublicationVisitsService;
				const session = yield* DatabaseSession;
				const [libPlugin] = yield* session.run((db) =>
					db
						.select({ id: tables.plugin.id })
						.from(tables.plugin)
						.where(eq(tables.plugin.packageId, libPackageId)),
				);
				assert(libPlugin);
				yield* session.run((db) =>
					db
						.insert(tables.entity)
						.values([
							owned("board-item", "Board item", "board-entity", boardPlugin.pluginId),
							owned("lib-item", "Lib item", "lib-entity", libPlugin.id),
							owned("notes-item", "Notes item", "notes-entity", notesPlugin.pluginId),
						]),
				);
				const visitors = [];
				for (const mode of ["live", "snapshot"] as const) {
					const visitor = yield* visitorOf(
						(yield* publications.create(owner, details(boardPage, mode))).publicationId,
					);
					expect(names(yield* visits.query(visitor, { query: "names" }))).toEqual([
						"First Alpha",
						"First Beta",
						"First Board item",
						"First Lib item",
					]);
					visitors.push(visitor);
				}

				const [, snapshot] = visitors;
				assert(snapshot);
				const [stored] = yield* session.run((db) =>
					db
						.select({ id: tables.publication.id, snapshot: tables.publication.snapshot })
						.from(tables.publication)
						.where(eq(tables.publication.id, snapshot.publicationId)),
				);
				const frozen = stored?.snapshot;
				assert(stored && frozen);
				const { composition } = frozen;
				const published = composition.identity.contributors.find(
					(contributor) =>
						contributor.kind === "plugin" && contributor.pluginId === boardPlugin.pluginId,
				);
				assert(published?.kind === "plugin");
				const contributors = [
					...composition.identity.contributors,
					{
						...published,
						pluginId: PluginId.make(notesPlugin.pluginId),
						packageId: yield* packageIdOf(notesPlugin.pluginId),
					},
				];
				yield* session.run((db) =>
					db
						.update(tables.publication)
						.set({
							snapshot: {
								...frozen,
								composition: {
									...composition,
									identity: { ...composition.identity, contributors },
								},
							},
						})
						.where(eq(tables.publication.id, stored.id)),
				);
				expect(yield* visits.page(snapshot).pipe(Effect.flip)).toMatchObject({
					reason: { code: "dependency-unavailable" },
				});
			}),
		testTimeout,
	);
});

const tallyPackageId = testPluginPackageId();
const strict = { type: "boolean", description: "Strict", label: { key: "tally.strict" } } as const;
const heading = {
	type: "string",
	description: "Heading",
	label: { key: "tally.heading" },
} as const;
const nameRows = document({
	items: rows(subject, {
		orderBy: [ascending(column(subject, "name"))],
		fields: [field("name", column(subject, "name"))],
	}),
});
const tallyQuery = (parameters?: PluginRyotQLDocument["parameters"]) => ({
	title: "Tally",
	description: "Tally",
	kind: "document" as const,
	document: parameters === undefined ? nameRows : { ...nameRows, parameters },
});
const tally = (version: string, ruled: boolean) =>
	revisionClientPackage(
		revisionPackage("tally", version, "tally-entity", tallyPackageId),
		{ homeView: null, routes: { "/": "home" }, exports: { home: pageExport() } },
		{
			queries: {
				names: tallyQuery(),
				flagged: tallyQuery({ fields: { strict } }),
				...(ruled
					? {
							ruled: tallyQuery({
								fields: { strict, heading },
								rules: [
									{
										path: ["heading"],
										kind: "validation",
										validation: { required: true },
										when: { value: true, operator: "eq", path: ["strict"] },
									},
								],
							}),
						}
					: {}),
			},
		},
	);

layer(services)((test) => {
	test.effect(
		"keeps a publication's queries working when a new revision adds one that cannot bind",
		() =>
			Effect.gen(function* () {
				yield* seed;
				yield* installRevisionPackage(tally("v1", false), owner.id);
				const publications = yield* PublicationsService;
				const visits = yield* PublicationVisitsService;
				const page = { ...boardPage, packageId: tallyPackageId };
				const { publicationId } = yield* publications.create(owner, {
					...details(page, "live"),
					arguments: { strict: true },
				});
				const visitor = yield* visitorOf(publicationId);
				yield* installRevisionPackage(tally("v2", true), owner.id);
				expect(yield* publications.status(owner, publicationId)).toEqual({ status: "ready" });
				for (const query of ["names", "flagged"]) {
					expect(names(yield* visits.query(visitor, { query }))).toEqual(["Alpha", "Beta"]);
				}
				expect(yield* visits.query(visitor, { query: "ruled" }).pipe(Effect.flip)).toMatchObject({
					_tag: "RyotQLBadRequest",
				});
			}),
		testTimeout,
	);
});

layer(services)((test) => {
	test.effect(
		"retries concurrent snapshot captures for one owner",
		() =>
			Effect.gen(function* () {
				yield* seed;
				const publications = yield* PublicationsService;
				const input = details(boardPage, "snapshot");
				const created = yield* Effect.all(
					[publications.create(owner, input), publications.create(owner, input)],
					{ concurrency: "unbounded" },
				);
				const [first] = created;
				assert(first);
				const republished = yield* Effect.all(
					[
						publications.republish(owner, { ...input, publicationId: first.publicationId }),
						publications.republish(owner, { ...input, publicationId: first.publicationId }),
					],
					{ concurrency: "unbounded" },
				);
				expect(
					republished.map(({ revision }) => revision).sort((left, right) => left - right),
				).toEqual([2, 3]);
			}),
		testTimeout,
	);
});
