import { expect } from "bun:test";

import { validationFailed } from "@ryot-io/contract/errors";
import type { PluginManifest } from "@ryot-io/contract/modules/plugins/manifest";
import {
	PluginConflictError,
	type PluginDiagnostic,
	PluginFirstPartyAppRequired,
	PluginNotFoundError,
	PluginRequestError,
} from "@ryot-io/contract/modules/plugins/schemas";
import {
	PluginCaptureId,
	PluginId,
	PluginPackageId,
	UserId,
} from "@ryot-io/contract/schema/brands";
import { entitlementRequired } from "@ryot-io/contract/schema/entitlement";
import { fixtureManifest, manifestCatalogs } from "@ryot-io/contract/testing";
import type { PluginSourceTree } from "@ryot-io/plugin-archive/source";
import {
	buildError,
	pluginBuildFailure,
	PluginBuildUnavailable,
} from "@ryot-io/plugin-build/diagnostics";
import { assert } from "@ryot-io/testing/assert";
import { assertExitFails } from "@ryot-io/testing/effect-assertions";
import { testTimeout } from "@ryot-io/testing/test-timeout";
import { layer } from "@voila.dev/effect-bun-test";
import { eq, sql } from "drizzle-orm";
import { Effect, Exit, Layer } from "effect";

import { ObjectStorageService } from "#modules/assets/storage/object-storage";
import { UploadIntentsService } from "#modules/assets/uploads/intents";
import { DatabaseSession } from "#platform/db/session";
import { provideEntitlements } from "#platform/entitlements.test-support";
import * as tables from "#schema/tables/combined";

import { PluginSourceBuilder } from "../builds/builder";
import { PluginInstallationRepository } from "../installations/repository";
import { PluginInstallationService } from "../installations/service";
import { privatePluginServiceLayer } from "../installations/service.test-support";
import { recordedAsBuilt } from "../source.test-support";
import { runPluginDraftBuild } from "./build-job";
import { jpegOf } from "./jpeg.test-support";
import { PluginDraftRepository } from "./repository";
import { PluginDraftService } from "./service";

const owner = UserId.make("owner");
const actor = { userId: owner, kind: "assistant" } as const;
const manifestEntry = "manifest/plugin.ts";
const text = (value: string) => new TextEncoder().encode(value);

const manifests = new Map<string, PluginManifest>();
/** Effects the builder runs, one per build, before it returns. */
const duringBuilds: Array<Effect.Effect<void>> = [];

/** A draft whose manifest module the test builder builds into `manifest`. */
const sourceOf = (manifest: PluginManifest): PluginSourceTree => {
	const token = `manifest-${manifests.size}`;
	manifests.set(token, manifest);
	return { [manifestEntry]: text(token) };
};

const brokenSource = { [manifestEntry]: text("export default {") };
const unavailableSource = { [manifestEntry]: text("unavailable") };

const builderLayer = Layer.mergeAll(
	Layer.succeed(
		PluginSourceBuilder,
		PluginSourceBuilder.of({
			build: ({ tree }) =>
				Effect.gen(function* () {
					yield* duringBuilds.shift() ?? Effect.void;
					const token = new TextDecoder().decode(tree[manifestEntry]);
					if (token === "unavailable") {
						return yield* new PluginBuildUnavailable({ message: "Compiler worker exited" });
					}
					const manifest = manifests.get(token);
					if (manifest === undefined) {
						return yield* pluginBuildFailure([
							buildError("compile", "syntax", "Unexpected end of input", manifestEntry),
						]);
					}
					return {
						warnings: [],
						dependencySources: [],
						pluginPackage: recordedAsBuilt({
							manifest,
							compiledScripts: [],
							catalogs: manifestCatalogs(manifest, { "test.fixture": "Draft" }),
						}),
					};
				}),
		}),
	),
	Layer.mock(UploadIntentsService)({}),
	Layer.mock(ObjectStorageService)({}),
);

const draftSlug = () => `draft-${crypto.randomUUID()}`;

const draftManifest = (slug: string): PluginManifest => ({
	...fixtureManifest(PluginPackageId.make(`owner/${slug}`)),
	hooks: [],
	scripts: [],
	signalSchemas: [],
});

const create = (slug: string, tree: PluginSourceTree, idempotencyKey?: string) =>
	Effect.flatMap(PluginDraftService, (service) =>
		service.create(actor, { slug, tree }, idempotencyKey),
	);

const writeFiles = (
	pluginId: string,
	expectedDraftRevision: number,
	files: PluginSourceTree,
	idempotencyKey?: string,
) =>
	Effect.flatMap(PluginDraftService, (service) =>
		service.writeFiles(actor, { files, pluginId, expectedDraftRevision }, idempotencyKey),
	);

const build = (pluginId: string, draftRevision: number) =>
	Effect.flatMap(PluginDraftService, (service) =>
		service.build(owner, { pluginId, draftRevision }),
	);

const workspace = (pluginId: string) =>
	Effect.flatMap(PluginDraftRepository, (workspaces) =>
		workspaces.find({ pluginId, ownerUserId: owner }),
	);

const pluginStatus = (pluginId: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({ status: tables.plugin.status })
				.from(tables.plugin)
				.where(eq(tables.plugin.id, pluginId)),
		),
	).pipe(Effect.map(([plugin]) => plugin?.status));

/** Builds a draft revision and activates its build, approving what its review asks for. */
const buildAndActivate = (pluginId: string, draftRevision: number) =>
	Effect.gen(function* () {
		const service = yield* PluginDraftService;
		const built = yield* build(pluginId, draftRevision);
		assert(built.build.status === "built");
		const review = yield* service.review(owner, { pluginId, draftRevision });
		return yield* service.activate(owner, {
			pluginId,
			draftRevision,
			approver: true,
			approved: review === null ? undefined : { impact: review.impact, changes: review.changes },
		});
	});

const stale = (pluginId: string, draftRevision: number) =>
	new PluginConflictError({
		reason: { draftRevision, code: "draft-revision-stale", pluginId: PluginId.make(pluginId) },
	});

const builtDraft = Effect.gen(function* () {
	const slug = draftSlug();
	const created = yield* create(slug, sourceOf(draftManifest(slug)));
	const built = yield* build(created.pluginId, 1);
	assert(built.build.status === "built");
	return { pluginId: created.pluginId, revisionId: built.build.revisionId };
});

type CaptureInput = Parameters<PluginDraftService["Service"]["saveCapture"]>[0];

const capture = (
	input: { readonly pluginId: string; readonly revisionId: string },
	overrides: Partial<CaptureInput> = {},
) =>
	Effect.flatMap(PluginDraftService, (service) =>
		service.saveCapture({
			...input,
			userId: owner,
			layout: "phone",
			firstParty: true,
			draftRevision: 1,
			image: jpegOf(390, 844),
			...overrides,
		}),
	);

const captureImage = (captureId: string, userId = owner) =>
	Effect.flatMap(PluginDraftService, (service) =>
		service.captureImage({ userId, firstParty: true, captureId: PluginCaptureId.make(captureId) }),
	);

const captureNotFound = (captureId: string) =>
	new PluginNotFoundError({
		reason: { code: "capture-not-found", captureId: PluginCaptureId.make(captureId) },
	});

const storedCaptures = (pluginId: string) =>
	Effect.flatMap(DatabaseSession, (session) =>
		session.run((db) =>
			db
				.select({
					layout: tables.pluginDraftCapture.layout,
					draftRevision: tables.pluginDraftCapture.draftRevision,
				})
				.from(tables.pluginDraftCapture)
				.where(eq(tables.pluginDraftCapture.pluginId, pluginId)),
		),
	);

layer(PluginDraftService.layer.pipe(Layer.provideMerge(privatePluginServiceLayer(builderLayer))))(
	"plugin workspace service",
	(it) => {
		it.effect(
			"lets one of two writes of the same draft revision through and refuses the other as stale",
			() =>
				Effect.gen(function* () {
					const slug = draftSlug();
					const created = yield* create(slug, brokenSource);
					expect(created).toMatchObject({ draftRevision: 1, packageId: `owner/${slug}` });
					const results = yield* Effect.forEach(
						["shared/a.ts", "shared/b.ts"],
						(path) =>
							Effect.exit(writeFiles(created.pluginId, 1, { [path]: text("export {};\n") })),
						{ concurrency: "unbounded" },
					);
					const written = results.filter(Exit.isSuccess);
					const [refused, ...others] = results.filter(Exit.isFailure);
					expect(written.map(({ value }) => value.draftRevision)).toEqual([2]);
					expect(others).toEqual([]);
					assert(refused);
					assertExitFails(refused, stale(created.pluginId, 2));
					expect(yield* workspace(created.pluginId)).toMatchObject({
						draftRevision: 2,
						origin: "assistant",
					});
				}),
			testTimeout,
		);

		it.effect(
			"records nothing for a build of a draft revision an edit replaced while it built",
			() =>
				Effect.gen(function* () {
					const slug = draftSlug();
					const created = yield* create(slug, sourceOf(draftManifest(slug)));
					const service = yield* PluginDraftService;
					duringBuilds.push(
						service
							.writeFiles(actor, {
								expectedDraftRevision: 1,
								pluginId: created.pluginId,
								files: { "shared/names.ts": text("export {};\n") },
							})
							.pipe(Effect.orDie, Effect.asVoid),
					);

					assertExitFails(
						yield* Effect.exit(build(created.pluginId, 1)),
						stale(created.pluginId, 2),
					);
					expect(yield* workspace(created.pluginId)).toMatchObject({
						lastBuild: null,
						draftRevision: 2,
						builtRevisionId: null,
					});
					const session = yield* DatabaseSession;
					expect(
						yield* session.run((db) =>
							db
								.select({ id: tables.pluginRevision.id })
								.from(tables.pluginRevision)
								.where(eq(tables.pluginRevision.pluginId, created.pluginId)),
						),
					).toEqual([]);
				}),
			testTimeout,
		);

		it.effect(
			"returns the original draft revision when a write is replayed with its key",
			() =>
				Effect.gen(function* () {
					const slug = draftSlug();
					const created = yield* create(slug, brokenSource, "create-key");
					const files = { "shared/names.ts": text("export const name = 1;\n") };
					expect(yield* writeFiles(created.pluginId, 1, files, "write-key")).toMatchObject({
						draftRevision: 2,
					});
					yield* writeFiles(created.pluginId, 2, { "shared/names.ts": text("export {};\n") });

					expect(yield* writeFiles(created.pluginId, 1, files, "write-key")).toMatchObject({
						draftRevision: 2,
					});
					expect(yield* create(slug, brokenSource, "create-key")).toEqual(created);
					expect(yield* workspace(created.pluginId)).toMatchObject({ draftRevision: 3 });
				}),
			testTimeout,
		);

		it.effect(
			"stores a failed build's diagnostics with the draft revision it built",
			() =>
				Effect.gen(function* () {
					const created = yield* create(draftSlug(), brokenSource);
					const diagnostics: ReadonlyArray<PluginDiagnostic> = [
						{
							code: "syntax",
							phase: "compile",
							severity: "error",
							file: manifestEntry,
							message: "Unexpected end of input",
						},
					];

					expect(yield* build(created.pluginId, 1)).toEqual({
						draftRevision: 1,
						pluginId: created.pluginId,
						build: { diagnostics, status: "failed" },
					});
					expect(yield* workspace(created.pluginId)).toMatchObject({
						builtRevisionId: null,
						lastBuild: { diagnostics, draftRevision: 1, status: "failed" },
					});
				}),
			testTimeout,
		);

		it.effect(
			"records a restored draft's build that would fail again as failed, and retries an unavailable build",
			() =>
				Effect.gen(function* () {
					const mismatched = yield* create(draftSlug(), sourceOf(draftManifest(draftSlug())));
					yield* runPluginDraftBuild({
						userId: owner,
						draftRevision: 1,
						pluginId: mismatched.pluginId,
					});
					expect(yield* workspace(mismatched.pluginId)).toMatchObject({
						builtRevisionId: null,
						lastBuild: { diagnostics: [], draftRevision: 1, status: "failed" },
					});

					const unavailable = yield* create(draftSlug(), unavailableSource);
					assertExitFails(
						yield* Effect.exit(
							runPluginDraftBuild({
								userId: owner,
								draftRevision: 1,
								pluginId: unavailable.pluginId,
							}),
						),
						new PluginRequestError({ reason: { code: "build-unavailable" } }),
					);
					expect(yield* workspace(unavailable.pluginId)).toMatchObject({ lastBuild: null });
				}),
			testTimeout,
		);

		it.effect(
			"stages a built draft as a revision whose definitions no catalog uses",
			() =>
				Effect.gen(function* () {
					const session = yield* DatabaseSession;
					const slug = draftSlug();
					const created = yield* create(slug, sourceOf(draftManifest(slug)));

					const built = yield* build(created.pluginId, 1);
					assert(built.build.status === "built");
					const { revisionId } = built.build;
					expect(yield* workspace(created.pluginId)).toMatchObject({
						builtDraftRevision: 1,
						builtRevisionId: revisionId,
						lastBuild: { diagnostics: [], status: "built", draftRevision: 1 },
					});
					const [plugin] = yield* session.run((db) =>
						db.select().from(tables.plugin).where(eq(tables.plugin.id, created.pluginId)),
					);
					expect(plugin).toMatchObject({ status: "pending", activeRevisionId: null });
					expect(
						yield* session.run((db) =>
							db
								.select({ slug: tables.definitionEntitySchema.slug })
								.from(tables.definitionEntitySchema)
								.where(eq(tables.definitionEntitySchema.pluginRevisionId, revisionId)),
						),
					).toEqual([{ slug: "fixture-entity" }]);
					expect(
						yield* session.run((db) =>
							db.execute(
								sql`select slug from user_entity_schema where plugin_id = ${created.pluginId}`,
								"objects",
							),
						),
					).toEqual([]);
				}),
			testTimeout,
		);

		it.effect(
			"creates a plugin again under the slug of one that was discarded or uninstalled, and discards an uninstalled one's draft",
			() =>
				Effect.gen(function* () {
					const slug = draftSlug();
					const service = yield* PluginDraftService;
					const first = yield* create(slug, brokenSource);
					yield* service.discard({
						userId: owner,
						firstParty: true,
						draftRevision: 1,
						pluginId: first.pluginId,
					});
					const second = yield* create(slug, sourceOf(draftManifest(slug)));
					expect(second).toEqual({ ...first, draftRevision: 1 });
					expect(yield* pluginStatus(first.pluginId)).toBe("pending");
					expect(yield* buildAndActivate(first.pluginId, 1)).toMatchObject({ status: "active" });

					const installations = yield* PluginInstallationRepository;
					const installation = yield* installations.findByUserAndPlugin(owner, first.pluginId);
					assert(installation);
					const [plugin] = yield* (yield* DatabaseSession).run((db) =>
						db
							.select({ activationId: tables.plugin.activationId })
							.from(tables.plugin)
							.where(eq(tables.plugin.id, first.pluginId)),
					);
					assert(plugin);
					yield* (yield* PluginInstallationService).uninstallPlugin(
						owner,
						installation.id,
						plugin.activationId,
					);
					expect(yield* workspace(first.pluginId)).toBeNull();

					expect(yield* create(slug, sourceOf(draftManifest(slug)))).toEqual({
						...first,
						draftRevision: 1,
					});
					expect(yield* pluginStatus(first.pluginId)).toBe("inactive");
					yield* service.discard({
						userId: owner,
						firstParty: true,
						draftRevision: 1,
						pluginId: first.pluginId,
					});
					expect(yield* workspace(first.pluginId)).toBeNull();
					expect(yield* pluginStatus(first.pluginId)).toBe("inactive");

					expect(yield* create(slug, sourceOf(draftManifest(slug)))).toEqual({
						...first,
						draftRevision: 1,
					});
					expect(yield* buildAndActivate(first.pluginId, 1)).toMatchObject({ status: "active" });
					expect(yield* pluginStatus(first.pluginId)).toBe("active");
				}),
			testTimeout,
		);

		it.effect(
			"answers another user's plugin as not found",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginDraftService;
					const slug = draftSlug();
					const created = yield* create(slug, sourceOf(draftManifest(slug)));
					yield* build(created.pluginId, 1);
					const other = UserId.make("recipient");
					const { pluginId } = created;
					const notFound = new PluginNotFoundError({
						reason: { pluginId, code: "plugin-not-found" },
					});
					const attempts: ReadonlyArray<Effect.Effect<unknown, { readonly message: string }>> = [
						service.writeFiles(
							{ userId: other, kind: "assistant" },
							{
								pluginId,
								expectedDraftRevision: 1,
								files: { "shared/a.ts": text("export {};\n") },
							},
						),
						service.build(other, { pluginId, draftRevision: 1 }),
						service.activate(other, { pluginId, approver: false, draftRevision: 1 }),
						service.discard({ pluginId, userId: other, firstParty: true, draftRevision: 1 }),
					];
					for (const attempt of attempts) {
						assertExitFails(yield* Effect.exit(attempt), notFound);
					}
					expect(yield* workspace(pluginId)).toMatchObject({
						draftRevision: 1,
						builtDraftRevision: 1,
					});
				}),
			testTimeout,
		);

		it.effect(
			"discards a draft that was never activated only from a first-party app at its draft revision",
			() =>
				Effect.gen(function* () {
					const service = yield* PluginDraftService;
					const created = yield* create(draftSlug(), brokenSource);
					const discard = (draftRevision: number, firstParty = true) =>
						service.discard(
							{ firstParty, draftRevision, userId: owner, pluginId: created.pluginId },
							"discard-key",
						);

					assertExitFails(
						yield* Effect.exit(discard(1, false)),
						new PluginFirstPartyAppRequired({ reason: { code: "first-party-app-required" } }),
					);
					yield* writeFiles(created.pluginId, 1, { "shared/names.ts": text("export {};\n") });
					assertExitFails(yield* Effect.exit(discard(1)), stale(created.pluginId, 2));
					yield* discard(2);
					yield* discard(2);
					expect(yield* workspace(created.pluginId)).toBeNull();
					const session = yield* DatabaseSession;
					const [plugin] = yield* session.run((db) =>
						db
							.select({ status: tables.plugin.status })
							.from(tables.plugin)
							.where(eq(tables.plugin.id, created.pluginId)),
					);
					expect(plugin).toEqual({ status: "inactive" });
				}),
			testTimeout,
		);

		it.effect(
			"replaces a layout's capture of the workspace build under a new ID",
			() =>
				Effect.gen(function* () {
					const draft = yield* builtDraft;
					const first = yield* capture(draft);
					expect(first).toMatchObject({
						width: 390,
						height: 844,
						layout: "phone",
						draftRevision: 1,
					});
					expect(yield* captureImage(first.captureId)).toEqual(jpegOf(390, 844));

					const replaced = yield* capture(draft, { image: jpegOf(400, 800) });
					const full = yield* capture(draft, { layout: "full", image: jpegOf(1600, 900) });
					expect(replaced.captureId).not.toBe(first.captureId);
					expect(yield* captureImage(replaced.captureId)).toEqual(jpegOf(400, 800));
					expect(yield* captureImage(full.captureId)).toEqual(jpegOf(1600, 900));
					assertExitFails(
						yield* Effect.exit(captureImage(first.captureId)),
						captureNotFound(first.captureId),
					);
					expect(
						(yield* storedCaptures(draft.pluginId)).map(({ layout }) => layout).sort(),
					).toEqual(["full", "phone"]);
				}),
			testTimeout,
		);

		it.effect(
			"refuses a capture of anything but the workspace build, or an image that is not a small enough JPEG",
			() =>
				Effect.gen(function* () {
					const draft = yield* builtDraft;
					yield* writeFiles(draft.pluginId, 1, { "shared/names.ts": text("export {};\n") });
					yield* capture(draft);
					const notTheBuild: ReadonlyArray<Partial<CaptureInput>> = [
						{ draftRevision: 2 },
						{ revisionId: "another-revision" },
					];
					for (const overrides of notTheBuild) {
						assertExitFails(
							yield* Effect.exit(capture(draft, overrides)),
							stale(draft.pluginId, 2),
						);
					}
					const invalid = validationFailed([{ path: ["image"], issue: "invalid-value" }]);
					for (const image of [text("not a jpeg"), jpegOf(1601, 900), jpegOf(900, 1601)]) {
						assertExitFails(yield* Effect.exit(capture(draft, { image })), invalid);
					}
					expect(yield* storedCaptures(draft.pluginId)).toEqual([
						{ layout: "phone", draftRevision: 1 },
					]);
				}),
			testTimeout,
		);

		it.effect(
			"keeps captures from other users, other apps and accounts without Pro",
			() =>
				Effect.gen(function* () {
					const draft = yield* builtDraft;
					const saved = yield* capture(draft);
					const other = UserId.make("recipient");
					assertExitFails(
						yield* Effect.exit(capture(draft, { userId: other })),
						new PluginNotFoundError({
							reason: { code: "plugin-not-found", pluginId: PluginId.make(draft.pluginId) },
						}),
					);
					assertExitFails(
						yield* Effect.exit(captureImage(saved.captureId, other)),
						captureNotFound(saved.captureId),
					);
					const service = yield* PluginDraftService;
					const firstPartyRequired = new PluginFirstPartyAppRequired({
						reason: { code: "first-party-app-required" },
					});
					assertExitFails(
						yield* Effect.exit(capture(draft, { firstParty: false })),
						firstPartyRequired,
					);
					assertExitFails(
						yield* Effect.exit(
							service.captureImage({
								userId: owner,
								firstParty: false,
								captureId: saved.captureId,
							}),
						),
						firstPartyRequired,
					);
					const withoutPro = yield* PluginDraftService.make.pipe(provideEntitlements([]));
					const attempts: ReadonlyArray<Effect.Effect<unknown, { readonly message: string }>> = [
						withoutPro.captureImage({
							userId: owner,
							firstParty: true,
							captureId: saved.captureId,
						}),
						withoutPro.saveCapture({
							...draft,
							userId: owner,
							layout: "full",
							firstParty: true,
							draftRevision: 1,
							image: jpegOf(390, 844),
						}),
					];
					for (const attempt of attempts) {
						assertExitFails(yield* Effect.exit(attempt), entitlementRequired("pro"));
					}
					expect(yield* storedCaptures(draft.pluginId)).toEqual([
						{ layout: "phone", draftRevision: 1 },
					]);
				}),
			testTimeout,
		);

		it.effect(
			"drops a workspace's captures with the workspace",
			() =>
				Effect.gen(function* () {
					const draft = yield* builtDraft;
					yield* capture(draft);
					yield* capture(draft, { layout: "full" });
					yield* (yield* PluginDraftService).discard({
						userId: owner,
						firstParty: true,
						draftRevision: 1,
						pluginId: draft.pluginId,
					});
					expect(yield* storedCaptures(draft.pluginId)).toEqual([]);
				}),
			testTimeout,
		);
	},
);
