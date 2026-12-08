import { DbError } from "@ryot-io/contract/errors";
import { ClientArtifact } from "@ryot-io/plugin-client-contract";
import { bytesEqual } from "@ryot-io/ts-utils/bytes";
import { jsonValueEquals } from "@ryot-io/ts-utils/json";
import { and, asc, eq } from "drizzle-orm";
import { Context, Effect, Layer, Schema } from "effect";

import { DatabaseSession } from "#platform/db/session";
import { clientArtifact, clientArtifactFile } from "#schema/tables/client-artifacts";

type FileRow = typeof clientArtifactFile.$inferSelect;
type ArtifactRow = typeof clientArtifact.$inferSelect;

export const clientArtifactMatches = (
	artifact: ClientArtifact,
	metadata: ArtifactRow,
	files: ReadonlyArray<FileRow>,
) =>
	metadata.hash === artifact.hash &&
	metadata.pageDeclarationHash ===
		("pageDeclarationHash" in artifact ? artifact.pageDeclarationHash : null) &&
	metadata.packageId === ("packageId" in artifact ? artifact.packageId : null) &&
	metadata.clientDeclarationHash ===
		("clientDeclarationHash" in artifact ? artifact.clientDeclarationHash : null) &&
	jsonValueEquals(metadata.imports, artifact.imports) &&
	metadata.format === ("format" in artifact ? artifact.format : null) &&
	metadata.apiVersion === ("apiVersion" in artifact ? artifact.apiVersion : null) &&
	metadata.bridgeVersion === ("bridgeVersion" in artifact ? artifact.bridgeVersion : null) &&
	metadata.compilerVersion === ("compilerVersion" in artifact ? artifact.compilerVersion : null) &&
	files.length === artifact.files.length &&
	artifact.files.every((file) =>
		files.some(
			(stored) =>
				stored.name === file.name &&
				bytesEqual(stored.contents, file.contents) &&
				stored.contentType === file.contentType &&
				stored.staticImports.length === file.staticImports.length &&
				stored.staticImports.every((value, index) => value === file.staticImports[index]),
		),
	);

export class ClientArtifactsRepository extends Context.Service<ClientArtifactsRepository>()(
	"@ryot-io/kernel-backend/modules/pages/bundles/repository/ClientArtifactsRepository",
	{
		make: Effect.gen(function* () {
			const session = yield* DatabaseSession;
			return {
				findArtifactFile: Effect.fn("ClientArtifactsRepository.findArtifactFile")(function* (
					hash: string,
					name: string,
				) {
					const [row] = yield* session.run((db) =>
						db
							.select({
								contents: clientArtifactFile.contents,
								contentType: clientArtifactFile.contentType,
							})
							.from(clientArtifactFile)
							.where(
								and(eq(clientArtifactFile.artifactHash, hash), eq(clientArtifactFile.name, name)),
							)
							.limit(1),
					);
					return row
						? { contentType: row.contentType, contents: new Uint8Array(row.contents) }
						: null;
				}),
				describe: Effect.fn("ClientArtifactsRepository.describe")(function* (hash: string) {
					const [metadata] = yield* session.run((db) =>
						db.select().from(clientArtifact).where(eq(clientArtifact.hash, hash)).limit(1),
					);
					if (!metadata) {
						return null;
					}
					const files = yield* session.run((db) =>
						db
							.select({
								name: clientArtifactFile.name,
								contentType: clientArtifactFile.contentType,
								staticImports: clientArtifactFile.staticImports,
							})
							.from(clientArtifactFile)
							.where(eq(clientArtifactFile.artifactHash, hash))
							.orderBy(asc(clientArtifactFile.name)),
					);
					const { pageDeclarationHash, ...description } = metadata;
					return {
						...description,
						...(pageDeclarationHash === null ? {} : { pageDeclarationHash }),
						files,
					};
				}),
				loadClientArtifact: Effect.fn("ClientArtifactsRepository.loadClientArtifact")(function* (
					hash: string,
				) {
					const [metadata] = yield* session.run((db) =>
						db.select().from(clientArtifact).where(eq(clientArtifact.hash, hash)).limit(1),
					);
					if (!metadata) {
						return yield* new DbError({ message: `Client artifact ${hash} is missing` });
					}
					const files = yield* session.run((db) =>
						db.select().from(clientArtifactFile).where(eq(clientArtifactFile.artifactHash, hash)),
					);
					const {
						format,
						packageId,
						apiVersion,
						bridgeVersion,
						compilerVersion,
						pageDeclarationHash,
						clientDeclarationHash,
						...identity
					} = metadata;
					const artifact = yield* Schema.decodeUnknownEffect(ClientArtifact)({
						...identity,
						...(pageDeclarationHash === null ? {} : { kind: "page", pageDeclarationHash }),
						...(packageId === null
							? { format, apiVersion, bridgeVersion, compilerVersion }
							: { packageId, clientDeclarationHash }),
						files: files.map(({ contents, artifactHash: _hash, ...file }) => ({
							...file,
							contents: new Uint8Array(contents),
						})),
					}).pipe(
						Effect.mapError(() => new DbError({ message: `Client artifact ${hash} is invalid` })),
					);
					if (!clientArtifactMatches(artifact, metadata, files)) {
						return yield* new DbError({
							message: `Client artifact ${hash} conflicts with immutable stored data`,
						});
					}
					return artifact;
				}),
				persistClientArtifact: Effect.fn("ClientArtifactsRepository.persistClientArtifact")(
					function* (artifact: ClientArtifact) {
						const [inserted] = yield* session.run((db) =>
							db
								.insert(clientArtifact)
								.values({
									hash: artifact.hash,
									imports: artifact.imports,
									format: "format" in artifact ? artifact.format : null,
									packageId: "packageId" in artifact ? artifact.packageId : null,
									apiVersion: "apiVersion" in artifact ? artifact.apiVersion : null,
									bridgeVersion: "bridgeVersion" in artifact ? artifact.bridgeVersion : null,
									compilerVersion: "compilerVersion" in artifact ? artifact.compilerVersion : null,
									pageDeclarationHash:
										"pageDeclarationHash" in artifact ? artifact.pageDeclarationHash : null,
									clientDeclarationHash:
										"clientDeclarationHash" in artifact ? artifact.clientDeclarationHash : null,
								})
								.onConflictDoNothing()
								.returning({ hash: clientArtifact.hash }),
						);
						if (inserted) {
							if (artifact.files.length > 0) {
								yield* session.run((db) =>
									db
										.insert(clientArtifactFile)
										.values(
											artifact.files.map((file) => ({
												...file,
												artifactHash: artifact.hash,
												contents: Buffer.from(file.contents),
											})),
										),
								);
							}
							return yield* Effect.void;
						}
						const [metadata] = yield* session.run((db) =>
							db
								.select()
								.from(clientArtifact)
								.where(eq(clientArtifact.hash, artifact.hash))
								.limit(1),
						);
						const files = yield* session.run((db) =>
							db
								.select()
								.from(clientArtifactFile)
								.where(eq(clientArtifactFile.artifactHash, artifact.hash)),
						);
						if (!metadata || !clientArtifactMatches(artifact, metadata, files)) {
							return yield* new DbError({
								message: `Client artifact ${artifact.hash} conflicts with immutable stored data`,
							});
						}
						return yield* Effect.void;
					},
				),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
