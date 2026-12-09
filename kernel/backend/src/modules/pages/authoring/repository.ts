import type { PageDraftBuildIdentity } from "@ryot-io/contract/modules/pages/identity";
import {
	PageAuthoringError,
	type PageDefinition,
	type PageOrigin,
} from "@ryot-io/contract/modules/pages/schemas";
import type { UserId } from "@ryot-io/contract/schema/brands";
import {
	CLIENT_API_VERSION,
	CLIENT_ARTIFACT_FORMAT,
	CLIENT_BRIDGE_PROTOCOL_VERSION,
	CLIENT_COMPILER_VERSION,
} from "@ryot-io/plugin-client-contract";
import { and, asc, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Context, Effect, Layer } from "effect";
import { chunksOf } from "effect/Array";

import { isForeignKeyViolation } from "#platform/db/errors";
import { INSERT_BATCH_ROWS, insertRows } from "#platform/db/insert-many";
import { DatabaseSession } from "#platform/db/session";
import { user } from "#schema/tables/auth";
import { clientArtifact } from "#schema/tables/client-artifacts";
import { page } from "#schema/tables/pages";

const owned = (userId: UserId, pageId: string) => and(eq(page.userId, userId), eq(page.id, pageId));
const publishedArtifact = alias(clientArtifact, "published_artifact");
const draftArtifact = alias(clientArtifact, "draft_artifact");
const builtByOtherVersions = (artifact: typeof draftArtifact | typeof publishedArtifact) =>
	or(
		ne(artifact.format, CLIENT_ARTIFACT_FORMAT),
		ne(artifact.apiVersion, CLIENT_API_VERSION),
		ne(artifact.bridgeVersion, CLIENT_BRIDGE_PROTOCOL_VERSION),
		ne(artifact.compilerVersion, CLIENT_COMPILER_VERSION),
	);
const staleHash = (artifact: typeof draftArtifact | typeof publishedArtifact) =>
	sql<null | string>`case when ${builtByOtherVersions(artifact)} then ${artifact.hash} end`;

export class PageAuthoringRepository extends Context.Service<PageAuthoringRepository>()(
	"@ryot-io/kernel-backend/modules/pages/authoring/repository/PageAuthoringRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			const find = Effect.fn("PageAuthoringRepository.find")(function* (
				userId: UserId,
				pageId: string,
			) {
				const [row] = yield* session.run((db) =>
					db.select().from(page).where(owned(userId, pageId)).limit(1),
				);
				return row ?? null;
			});
			const findCompiledDraft = Effect.fn("PageAuthoringRepository.findCompiledDraft")(function* (
				userId: UserId,
				identity: PageDraftBuildIdentity,
			) {
				const row = yield* find(userId, identity.pageId);
				return row &&
					row.draftRevision === identity.draftRevision &&
					row.draftCompiledRevision === identity.draftRevision &&
					row.draftDefinitionHash === identity.definitionHash &&
					row.draftArtifactHash === identity.artifactHash
					? row
					: null;
			});

			const lock = Effect.fn("PageAuthoringRepository.lock")(function* (
				userId: UserId,
				pageId: string,
			) {
				const [row] = yield* session.run((db) =>
					db.select().from(page).where(owned(userId, pageId)).for("update").limit(1),
				);
				return row ?? null;
			});
			const insertMany = Effect.fn("PageAuthoringRepository.insertMany")(function* (
				rows: ReadonlyArray<typeof page.$inferInsert>,
			) {
				const inserted = yield* Effect.forEach(chunksOf(rows, INSERT_BATCH_ROWS), (chunk) =>
					session.run((db) =>
						insertRows(db, page, chunk).returning({
							id: page.id,
							draftRevision: page.draftRevision,
						}),
					),
				);
				return inserted.flat();
			});
			const create = Effect.fn("PageAuthoringRepository.create")(function* (
				userId: UserId,
				input: {
					readonly slug: string;
					readonly name: string;
					readonly origin: PageOrigin;
					readonly definitionHash: string;
					readonly definition: PageDefinition;
				},
			) {
				const [row] = yield* insertMany([
					{
						userId,
						slug: input.slug,
						name: input.name,
						writeAccess: false,
						origin: input.origin,
						draftDefinition: input.definition,
						draftDefinitionHash: input.definitionHash,
					},
				]);
				if (!row) {
					return yield* Effect.die("Page insert returned no row");
				}
				return { pageId: row.id, draftRevision: row.draftRevision };
			});
			const replaceDraft = Effect.fn("PageAuthoringRepository.replaceDraft")(function* (
				userId: UserId,
				pageId: string,
				definition: PageDefinition,
				definitionHash: string,
				origin: PageOrigin,
			) {
				const [row] = yield* session.run((db) =>
					db
						.update(page)
						.set({
							origin,
							draftArtifactHash: null,
							draftDefinition: definition,
							draftCompiledRevision: null,
							draftDefinitionHash: definitionHash,
							draftRevision: sql`${page.draftRevision} + 1`,
							...(origin === "assistant"
								? { writeAccess: false, authorityRevision: sql`${page.authorityRevision} + 1` }
								: {}),
						})
						.where(owned(userId, pageId))
						.returning({ pageId: page.id, draftRevision: page.draftRevision }),
				);
				if (!row) {
					return yield* Effect.die("Locked page disappeared");
				}
				return row;
			});
			const recordBuild = Effect.fn("PageAuthoringRepository.recordBuild")(function* (
				userId: UserId,
				pageId: string,
				current: typeof page.$inferSelect,
				artifactHash: string,
				publish: boolean,
			) {
				yield* session.run((db) =>
					db
						.update(page)
						.set({
							draftArtifactHash: artifactHash,
							draftCompiledRevision: current.draftRevision,
							...(publish
								? {
										publishedArtifactHash: artifactHash,
										publishedRevision: current.draftRevision,
										publishedDefinition: current.draftDefinition,
										publishedDefinitionHash: current.draftDefinitionHash,
									}
								: {}),
						})
						.where(owned(userId, pageId)),
				);
			});
			const listWithStaleArtifacts = Effect.fn("PageAuthoringRepository.listWithStaleArtifacts")(
				function* (after: null | string, limit: number) {
					return yield* session.run((db) =>
						db
							.select({
								id: page.id,
								userId: page.userId,
								draft: staleHash(draftArtifact),
								published: staleHash(publishedArtifact),
							})
							.from(page)
							.innerJoin(user, eq(user.id, page.userId))
							.leftJoin(draftArtifact, eq(draftArtifact.hash, page.draftArtifactHash))
							.leftJoin(publishedArtifact, eq(publishedArtifact.hash, page.publishedArtifactHash))
							.where(
								and(
									after === null ? undefined : gt(page.id, after),
									isNull(user.retiringAt),
									or(builtByOtherVersions(draftArtifact), builtByOtherVersions(publishedArtifact)),
								),
							)
							.orderBy(asc(page.id))
							.limit(limit),
					);
				},
			);
			const replaceArtifact = Effect.fn("PageAuthoringRepository.replaceArtifact")(function* (
				userId: UserId,
				pageId: string,
				stage: "draft" | "published",
				artifactHash: string,
			) {
				yield* session.run((db) =>
					db
						.update(page)
						.set({
							updatedAt: sql`${page.updatedAt}`,
							...(stage === "draft"
								? { draftArtifactHash: artifactHash }
								: { publishedArtifactHash: artifactHash }),
						})
						.where(owned(userId, pageId)),
				);
			});
			const setWriteAccess = Effect.fn("PageAuthoringRepository.setWriteAccess")(function* (
				userId: UserId,
				pageId: string,
				writeAccess: boolean,
			) {
				yield* session.run((db) =>
					db
						.update(page)
						.set({ writeAccess, authorityRevision: sql`${page.authorityRevision} + 1` })
						.where(owned(userId, pageId)),
				);
				return { pageId };
			});
			const remove = Effect.fn("PageAuthoringRepository.remove")(function* (
				userId: UserId,
				pageId: string,
			) {
				yield* session
					.run((db) => db.delete(page).where(owned(userId, pageId)))
					.pipe(
						Effect.mapError((error) =>
							isForeignKeyViolation(error) &&
							(error.constraint === "publication_page_owner_fk" ||
								(error.table === "saved_view" && error.constraint === "saved_view_page_owner_fk") ||
								error.constraint === `${error.table}_page_id_user_id_fkey`)
								? new PageAuthoringError({ reason: { code: "page-in-use" } })
								: error,
						),
					);
				return { pageId };
			});
			return {
				find,
				lock,
				create,
				remove,
				insertMany,
				recordBuild,
				replaceDraft,
				setWriteAccess,
				replaceArtifact,
				findCompiledDraft,
				listWithStaleArtifacts,
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
