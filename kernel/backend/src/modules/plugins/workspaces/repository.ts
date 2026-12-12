import { DbError } from "@ryot-io/contract/errors";
import type { PluginDiagnostic } from "@ryot-io/contract/modules/plugins/schemas";
import type { PluginCaptureLayout } from "@ryot-io/contract/modules/plugins/workspaces";
import { SOURCE_LOCALE } from "@ryot-io/i18n/locale";
import { pluginSourceHash, type PluginSourceTree } from "@ryot-io/plugin-archive/source";
import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import {
	and,
	asc,
	desc,
	eq,
	getTableColumns,
	inArray,
	ne,
	notInArray,
	sql,
	type SQLWrapper,
} from "drizzle-orm";
import { Context, Effect, Layer, Result } from "effect";

import { rootRouteResolves } from "#modules/pages/preparation/prepare";
import { DatabaseSession } from "#platform/db/session";
import * as schema from "#schema/tables/combined";
import type { PluginWorkspaceOrigin, PluginWorkspaceTrialKind } from "#schema/tables/core";

type PluginWorkspaceBuildResult =
	| { readonly status: "failed"; readonly diagnostics: ReadonlyArray<PluginDiagnostic> }
	| {
			readonly status: "built";
			readonly revisionId: string;
			readonly diagnostics: ReadonlyArray<PluginDiagnostic>;
	  };

const utf8 = new TextDecoder("utf-8", { fatal: true });

const fileRows = (pluginId: string, tree: PluginSourceTree, paths: ReadonlyArray<string>) =>
	paths.flatMap((path) => {
		const contents = tree[path];
		return contents === undefined
			? []
			: [
					{
						path,
						pluginId,
						contents: Buffer.from(contents),
						isText: Result.isSuccess(Result.try(() => utf8.decode(contents))),
					},
				];
	});

/** The source hash of the revision `revisionId` names. */
const revisionSourceHash = (revisionId: SQLWrapper) =>
	sql`(select ${schema.pluginRevision.sourceHash} from ${schema.pluginRevision} where ${schema.pluginRevision.id} = ${revisionId})`;

/** The content hash of the revision `revisionId` names. */
const revisionContentHash = (revisionId: SQLWrapper) =>
	sql<
		null | string
	>`(select ${schema.pluginRevision.contentHash} from ${schema.pluginRevision} where ${schema.pluginRevision.id} = ${revisionId})`;

const workspaceColumns = {
	...getTableColumns(schema.pluginWorkspace),
	packageId: schema.plugin.packageId,
};

const summaryColumns = {
	...workspaceColumns,
	status: schema.plugin.status,
	name: schema.pluginRevision.name,
	catalog: schema.pluginRevisionCatalog.catalog,
	activeRevisionId: schema.plugin.activeRevisionId,
	pendingRevisionId: schema.pluginPendingActivation.revisionId,
	activeContentHash: revisionContentHash(schema.plugin.activeRevisionId),
	builtContentHash: revisionContentHash(schema.pluginWorkspace.builtRevisionId),
	activeSourceHash: sql<null | string>`${revisionSourceHash(schema.plugin.activeRevisionId)}`,
};

const owned = (input: { readonly pluginId: string; readonly ownerUserId: string }) =>
	and(
		eq(schema.pluginWorkspace.pluginId, input.pluginId),
		eq(schema.pluginWorkspace.ownerUserId, input.ownerUserId),
	);

/** Owns each private plugin's draft workspace: its fenced draft revision, source files and last build. */
export class PluginWorkspaceRepository extends Context.Service<PluginWorkspaceRepository>()(
	"@ryot-io/kernel-backend/modules/plugins/workspaces/repository/PluginWorkspaceRepository",
	{
		make: Effect.gen(function* () {
			const database = yield* DatabaseSession;
			const insertFiles = Effect.fn("PluginWorkspaceRepository.insertFiles")(function* (
				pluginId: string,
				tree: PluginSourceTree,
				paths: ReadonlyArray<string>,
			) {
				const rows = fileRows(pluginId, tree, paths);
				if (rows.length === 0) {
					return;
				}
				yield* database.run((db) =>
					db
						.insert(schema.pluginWorkspaceFile)
						.values(rows)
						.onConflictDoUpdate({
							set: { isText: sql`excluded.is_text`, contents: sql`excluded.contents` },
							target: [schema.pluginWorkspaceFile.pluginId, schema.pluginWorkspaceFile.path],
						}),
				);
			});

			/** Creates the workspace of a plugin row the caller has just reserved, at draft revision 1. */
			const create = Effect.fn("PluginWorkspaceRepository.create")(function* (input: {
				readonly pluginId: string;
				readonly ownerUserId: string;
				readonly tree: PluginSourceTree;
				readonly origin: PluginWorkspaceOrigin;
			}) {
				yield* database.requireTransaction;
				const [row] = yield* database.run((db) =>
					db
						.insert(schema.pluginWorkspace)
						.values({
							origin: input.origin,
							pluginId: input.pluginId,
							ownerUserId: input.ownerUserId,
							draftSourceHash: pluginSourceHash(input.tree),
						})
						.returning(),
				);
				if (!row) {
					return yield* new DbError({ message: "Plugin workspace insert returned no row" });
				}
				yield* insertFiles(input.pluginId, input.tree, Object.keys(input.tree));
				return row;
			});

			const find = Effect.fn("PluginWorkspaceRepository.find")(function* (input: {
				readonly pluginId: string;
				readonly ownerUserId: string;
			}) {
				const [row] = yield* database.run((db) =>
					db
						.select(workspaceColumns)
						.from(schema.pluginWorkspace)
						.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginWorkspace.pluginId))
						.where(owned(input))
						.limit(1),
				);
				return row ?? null;
			});

			const lock = Effect.fn("PluginWorkspaceRepository.lock")(function* (input: {
				readonly pluginId: string;
				readonly ownerUserId: string;
			}) {
				yield* database.requireTransaction;
				const [row] = yield* database.run((db) =>
					db
						.select(workspaceColumns)
						.from(schema.pluginWorkspace)
						.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginWorkspace.pluginId))
						.where(owned(input))
						.limit(1)
						.for("update", { of: schema.pluginWorkspace }),
				);
				return row ?? null;
			});

			/**
			 * The owner's workspaces, or the one of `pluginId`, by package ID, with their plugin's status,
			 * active and pending revisions, the content hashes of the built and active revisions, the
			 * active revision's source hash, and the name of its built revision, or else its active one,
			 * with that revision's source-locale catalog.
			 */
			const summaries = Effect.fn("PluginWorkspaceRepository.summaries")(function* (input: {
				readonly pluginId?: string;
				readonly ownerUserId: string;
			}) {
				return yield* database.run((db) =>
					db
						.select(summaryColumns)
						.from(schema.pluginWorkspace)
						.innerJoin(schema.plugin, eq(schema.plugin.id, schema.pluginWorkspace.pluginId))
						.leftJoin(
							schema.pluginPendingActivation,
							eq(schema.pluginPendingActivation.pluginId, schema.pluginWorkspace.pluginId),
						)
						.leftJoin(
							schema.pluginRevision,
							eq(
								schema.pluginRevision.id,
								sql`coalesce(${schema.pluginWorkspace.builtRevisionId}, ${schema.plugin.activeRevisionId})`,
							),
						)
						.leftJoin(
							schema.pluginRevisionCatalog,
							and(
								eq(schema.pluginRevisionCatalog.pluginRevisionId, schema.pluginRevision.id),
								eq(schema.pluginRevisionCatalog.locale, SOURCE_LOCALE),
							),
						)
						.where(
							and(
								eq(schema.pluginWorkspace.ownerUserId, input.ownerUserId),
								input.pluginId === undefined
									? undefined
									: eq(schema.pluginWorkspace.pluginId, input.pluginId),
							),
						)
						.orderBy(asc(schema.plugin.packageId)),
				);
			});

			const exists = Effect.fn("PluginWorkspaceRepository.exists")(function* (pluginId: string) {
				const [row] = yield* database.run((db) =>
					db
						.select({ pluginId: schema.pluginWorkspace.pluginId })
						.from(schema.pluginWorkspace)
						.where(eq(schema.pluginWorkspace.pluginId, pluginId))
						.limit(1),
				);
				return row !== undefined;
			});

			const readTree = Effect.fn("PluginWorkspaceRepository.readTree")(function* (
				pluginId: string,
			) {
				const rows = yield* database.run((db) =>
					db
						.select({
							path: schema.pluginWorkspaceFile.path,
							contents: schema.pluginWorkspaceFile.contents,
						})
						.from(schema.pluginWorkspaceFile)
						.where(eq(schema.pluginWorkspaceFile.pluginId, pluginId)),
				);
				const tree: PluginSourceTree = Object.fromEntries(
					rows
						.map(({ path, contents }) => [path, new Uint8Array(contents)] as const)
						.sort(([left], [right]) => compareCodeUnits(left, right)),
				);
				return tree;
			});

			/**
			 * Replaces the draft tree when the workspace is still at `expectedDraftRevision`, rewriting only
			 * the files that changed, and returns the workspace at its next draft revision, or `null` when
			 * the revision moved.
			 */
			const writeTree = Effect.fn("PluginWorkspaceRepository.writeTree")(function* (input: {
				readonly pluginId: string;
				readonly tree: PluginSourceTree;
				readonly origin: PluginWorkspaceOrigin;
				readonly expectedDraftRevision: number;
			}) {
				yield* database.requireTransaction;
				const [row] = yield* database.run((db) =>
					db
						.update(schema.pluginWorkspace)
						.set({
							origin: input.origin,
							draftSourceHash: pluginSourceHash(input.tree),
							draftRevision: sql`${schema.pluginWorkspace.draftRevision} + 1`,
						})
						.where(
							and(
								eq(schema.pluginWorkspace.pluginId, input.pluginId),
								eq(schema.pluginWorkspace.draftRevision, input.expectedDraftRevision),
							),
						)
						.returning(),
				);
				if (!row) {
					return null;
				}
				const stored = new Map(
					(yield* database.run((db) =>
						db
							.select({
								path: schema.pluginWorkspaceFile.path,
								digest: sql<string>`encode(sha256(${schema.pluginWorkspaceFile.contents}), 'hex')`,
							})
							.from(schema.pluginWorkspaceFile)
							.where(eq(schema.pluginWorkspaceFile.pluginId, input.pluginId)),
					)).map(({ path, digest }) => [path, digest]),
				);
				const removed = [...stored.keys()].filter((path) => input.tree[path] === undefined);
				if (removed.length > 0) {
					yield* database.run((db) =>
						db
							.delete(schema.pluginWorkspaceFile)
							.where(
								and(
									eq(schema.pluginWorkspaceFile.pluginId, input.pluginId),
									inArray(schema.pluginWorkspaceFile.path, removed),
								),
							),
					);
				}
				yield* insertFiles(
					input.pluginId,
					input.tree,
					Object.entries(input.tree)
						.filter(([path, contents]) => stored.get(path) !== sha256Hex(contents))
						.map(([path]) => path),
				);
				return row;
			});

			/** Records a build of `draftRevision`, returning false when the draft has moved on since. */
			const recordBuild = Effect.fn("PluginWorkspaceRepository.recordBuild")(function* (input: {
				readonly pluginId: string;
				readonly draftRevision: number;
				readonly build: PluginWorkspaceBuildResult;
			}) {
				yield* database.requireTransaction;
				const { build, draftRevision } = input;
				const [revision] =
					build.status === "built"
						? yield* database.run((db) =>
								db
									.select({ client: schema.pluginRevision.client })
									.from(schema.pluginRevision)
									.where(eq(schema.pluginRevision.id, build.revisionId))
									.limit(1),
							)
						: [];
				const [row] = yield* database.run((db) =>
					db
						.update(schema.pluginWorkspace)
						.set({
							lastBuild: { draftRevision, status: build.status, diagnostics: build.diagnostics },
							...(build.status === "built"
								? {
										builtDraftRevision: draftRevision,
										builtRevisionId: build.revisionId,
										builtPreviewable: rootRouteResolves(revision?.client),
									}
								: {}),
						})
						.where(
							and(
								eq(schema.pluginWorkspace.pluginId, input.pluginId),
								eq(schema.pluginWorkspace.draftRevision, draftRevision),
							),
						)
						.returning({ pluginId: schema.pluginWorkspace.pluginId }),
				);
				return row !== undefined;
			});

			/**
			 * Replaces the draft of a plugin the caller has just staged `revisionId` of from `tree`, at the
			 * next draft revision, and records that revision as its build. A plugin without a workspace
			 * gets one.
			 */
			const replaceBuilt = Effect.fn("PluginWorkspaceRepository.replaceBuilt")(function* (input: {
				readonly pluginId: string;
				readonly revisionId: string;
				readonly ownerUserId: string;
				readonly tree: PluginSourceTree;
				readonly origin: PluginWorkspaceOrigin;
			}) {
				const current = yield* lock(input);
				const written =
					current === null
						? yield* create(input)
						: yield* writeTree({ ...input, expectedDraftRevision: current.draftRevision });
				if (!written) {
					return yield* new DbError({ message: "Locked plugin workspace draft moved" });
				}
				yield* recordBuild({
					pluginId: input.pluginId,
					draftRevision: written.draftRevision,
					build: { status: "built", diagnostics: [], revisionId: input.revisionId },
				});
				return yield* Effect.void;
			});

			/**
			 * Creates the workspace of a plugin a backup restored, at draft revision 1. When the tree is the
			 * source of the plugin's active revision, that revision is recorded as its build; returns
			 * whether it was.
			 */
			const createRestored = Effect.fn("PluginWorkspaceRepository.createRestored")(
				function* (input: {
					readonly pluginId: string;
					readonly ownerUserId: string;
					readonly tree: PluginSourceTree;
					readonly origin: PluginWorkspaceOrigin;
				}) {
					const created = yield* create(input);
					const [active] = yield* database.run((db) =>
						db
							.select({ revisionId: schema.plugin.activeRevisionId })
							.from(schema.plugin)
							.where(
								and(
									eq(schema.plugin.id, input.pluginId),
									sql`${revisionSourceHash(schema.plugin.activeRevisionId)} = ${created.draftSourceHash}`,
								),
							)
							.limit(1),
					);
					if (!active?.revisionId) {
						return { built: false, draftRevision: created.draftRevision };
					}
					yield* recordBuild({
						pluginId: input.pluginId,
						draftRevision: created.draftRevision,
						build: { status: "built", diagnostics: [], revisionId: active.revisionId },
					});
					return { built: true, draftRevision: created.draftRevision };
				},
			);

			/**
			 * Points the plugin's workspace at `revisionId`, a revision of the plugin just activated, when
			 * the workspace's build is another build of the same source, such as the one a rebuild replaced.
			 */
			const adoptActivatedBuild = Effect.fn("PluginWorkspaceRepository.adoptActivatedBuild")(
				function* (input: { readonly pluginId: string; readonly revisionId: string }) {
					yield* database.run((db) =>
						db
							.update(schema.pluginWorkspace)
							.set({ builtRevisionId: input.revisionId })
							.where(
								and(
									eq(schema.pluginWorkspace.pluginId, input.pluginId),
									ne(schema.pluginWorkspace.builtRevisionId, input.revisionId),
									sql`${revisionSourceHash(schema.pluginWorkspace.builtRevisionId)} = ${revisionSourceHash(sql`${input.revisionId}`)}`,
								),
							),
					);
				},
			);

			const revisionEntries = Effect.fn("PluginWorkspaceRepository.revisionEntries")(function* (
				pluginId: string,
				revisionIds: ReadonlyArray<string>,
			) {
				const revisions = yield* database.run((db) =>
					db
						.select({
							id: schema.pluginRevision.id,
							queries: schema.pluginRevision.queries,
							operations: schema.pluginRevision.operations,
						})
						.from(schema.pluginRevision)
						.where(
							and(
								eq(schema.pluginRevision.pluginId, pluginId),
								inArray(schema.pluginRevision.id, [...revisionIds]),
							),
						),
				);
				const scripts = yield* database.run((db) =>
					db
						.select({
							slug: schema.sandboxScript.slug,
							contentHash: schema.sandboxScript.contentHash,
							revisionId: schema.sandboxScript.pluginRevisionId,
						})
						.from(schema.sandboxScript)
						.where(
							inArray(
								schema.sandboxScript.pluginRevisionId,
								revisions.map(({ id }) => id),
							),
						),
				);
				return revisions.map(({ id, queries, operations }) => ({
					id,
					queries,
					operations,
					scripts: new Map(
						scripts
							.filter(({ revisionId }) => revisionId === id)
							.map(({ slug, contentHash }) => [slug, contentHash]),
					),
				}));
			});

			const trials = Effect.fn("PluginWorkspaceRepository.trials")(function* (pluginId: string) {
				return yield* database.run((db) =>
					db
						.select({
							kind: schema.pluginWorkspaceTrial.kind,
							name: schema.pluginWorkspaceTrial.name,
							signature: schema.pluginWorkspaceTrial.signature,
						})
						.from(schema.pluginWorkspaceTrial)
						.where(eq(schema.pluginWorkspaceTrial.pluginId, pluginId)),
				);
			});

			const recordTrial = Effect.fn("PluginWorkspaceRepository.recordTrial")(function* (
				input: {
					readonly name: string;
					readonly pluginId: string;
					readonly signature: string;
					readonly kind: PluginWorkspaceTrialKind;
				},
				kept: ReadonlyArray<string>,
			) {
				yield* database.run((db) =>
					db.insert(schema.pluginWorkspaceTrial).values(input).onConflictDoNothing(),
				);
				yield* database.run((db) =>
					db
						.delete(schema.pluginWorkspaceTrial)
						.where(
							and(
								eq(schema.pluginWorkspaceTrial.pluginId, input.pluginId),
								notInArray(schema.pluginWorkspaceTrial.signature, [...kept]),
							),
						),
				);
			});

			const recordUntriedAnswer = Effect.fn("PluginWorkspaceRepository.recordUntriedAnswer")(
				function* (pluginId: string, draftRevision: number) {
					yield* database.run((db) =>
						db
							.update(schema.pluginWorkspace)
							.set({ untriedDraftRevision: draftRevision })
							.where(eq(schema.pluginWorkspace.pluginId, pluginId)),
					);
				},
			);

			const putCapture = Effect.fn("PluginWorkspaceRepository.putCapture")(function* (input: {
				readonly width: number;
				readonly height: number;
				readonly pluginId: string;
				readonly revisionId: string;
				readonly contents: Uint8Array;
				readonly draftRevision: number;
				readonly layout: PluginCaptureLayout;
			}) {
				const [row] = yield* database.run((db) =>
					db
						.insert(schema.pluginWorkspaceCapture)
						.values({ ...input, contents: Buffer.from(input.contents) })
						.onConflictDoUpdate({
							target: [
								schema.pluginWorkspaceCapture.pluginId,
								schema.pluginWorkspaceCapture.layout,
							],
							set: {
								id: sql`excluded.id`,
								width: sql`excluded.width`,
								height: sql`excluded.height`,
								contents: sql`excluded.contents`,
								createdAt: sql`excluded.created_at`,
								revisionId: sql`excluded.revision_id`,
								draftRevision: sql`excluded.draft_revision`,
							},
						})
						.returning({
							id: schema.pluginWorkspaceCapture.id,
							createdAt: schema.pluginWorkspaceCapture.createdAt,
						}),
				);
				if (!row) {
					return yield* new DbError({ message: "Plugin workspace capture upsert returned no row" });
				}
				return row;
			});

			const capture = Effect.fn("PluginWorkspaceRepository.capture")(function* (input: {
				readonly captureId: string;
				readonly ownerUserId: string;
			}) {
				const [row] = yield* database.run((db) =>
					db
						.select({
							layout: schema.pluginWorkspaceCapture.layout,
							contents: schema.pluginWorkspaceCapture.contents,
							pluginId: schema.pluginWorkspaceCapture.pluginId,
							draftRevision: schema.pluginWorkspaceCapture.draftRevision,
						})
						.from(schema.pluginWorkspaceCapture)
						.innerJoin(
							schema.pluginWorkspace,
							eq(schema.pluginWorkspace.pluginId, schema.pluginWorkspaceCapture.pluginId),
						)
						.where(
							and(
								eq(schema.pluginWorkspaceCapture.id, input.captureId),
								eq(schema.pluginWorkspace.ownerUserId, input.ownerUserId),
							),
						)
						.limit(1),
				);
				return row ? { ...row, contents: new Uint8Array(row.contents) } : null;
			});

			const latestCapture = Effect.fn("PluginWorkspaceRepository.latestCapture")(function* (input: {
				readonly pluginId: string;
				readonly layout: null | PluginCaptureLayout;
			}) {
				const [row] = yield* database.run((db) =>
					db
						.select({
							id: schema.pluginWorkspaceCapture.id,
							width: schema.pluginWorkspaceCapture.width,
							height: schema.pluginWorkspaceCapture.height,
							layout: schema.pluginWorkspaceCapture.layout,
							contents: schema.pluginWorkspaceCapture.contents,
							createdAt: schema.pluginWorkspaceCapture.createdAt,
							draftRevision: schema.pluginWorkspaceCapture.draftRevision,
						})
						.from(schema.pluginWorkspaceCapture)
						.where(
							and(
								eq(schema.pluginWorkspaceCapture.pluginId, input.pluginId),
								input.layout === null
									? undefined
									: eq(schema.pluginWorkspaceCapture.layout, input.layout),
							),
						)
						.orderBy(desc(schema.pluginWorkspaceCapture.createdAt))
						.limit(1),
				);
				return row ? { ...row, contents: new Uint8Array(row.contents) } : null;
			});

			const remove = Effect.fn("PluginWorkspaceRepository.remove")(function* (pluginId: string) {
				yield* database.run((db) =>
					db.delete(schema.pluginWorkspace).where(eq(schema.pluginWorkspace.pluginId, pluginId)),
				);
			});

			return {
				find,
				lock,
				create,
				exists,
				remove,
				trials,
				capture,
				readTree,
				summaries,
				writeTree,
				putCapture,
				recordBuild,
				recordTrial,
				replaceBuilt,
				latestCapture,
				createRestored,
				revisionEntries,
				recordUntriedAnswer,
				adoptActivatedBuild,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
