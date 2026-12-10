import { isCurrentServerArtifact } from "@ryot-io/plugin-client-contract";
import { compareCodeUnits } from "@ryot-io/ts-utils/order";
import { Context, Effect, Layer, Schema } from "effect";

import { ImageClientArtifacts } from "./image-artifacts";
import { ClientArtifactsRepository } from "./repository";

export class ClientArtifactOutdated extends Schema.TaggedError<
	ClientArtifactOutdated,
	{ readonly brand: unique symbol }
>()("ClientArtifactOutdated", { hash: Schema.String }) {}

export class ClientArtifactStore extends Context.Service<ClientArtifactStore>()(
	"@ryot-io/kernel-backend/modules/pages/bundles/store/ClientArtifactStore",
	{
		make: Effect.gen(function* () {
			const image = yield* ImageClientArtifacts;
			const repository = yield* ClientArtifactsRepository;
			const describe = (
				hash: string,
			): ReturnType<ClientArtifactsRepository["Service"]["describe"]> => {
				const artifact = image.imageArtifactsByHash.get(hash);
				if (!artifact) {
					return repository.describe(hash);
				}
				const { files, ...metadata } = artifact;
				return Effect.succeed({
					...metadata,
					packageId: null,
					clientDeclarationHash: null,
					files: files
						.map(({ contents: _contents, ...file }) => file)
						.sort((left, right) => compareCodeUnits(left.name, right.name)),
				});
			};
			const findFile = (hash: string, fileName: string) => {
				const artifact = image.imageArtifactsByHash.get(hash);
				if (!artifact) {
					return repository.findArtifactFile(hash, fileName);
				}
				const file = artifact.files.find(({ name }) => name === fileName);
				return Effect.succeed(
					file ? { contents: file.contents, contentType: file.contentType } : null,
				);
			};
			return {
				describe,
				findFile,
				isPublic: (hash: string) => image.publicArtifactHashes.has(hash),
				exists: (hash: string) => Effect.map(describe(hash), (metadata) => metadata !== null),
				retain: Effect.fn("ClientArtifactStore.retain")(function* (hashes: readonly string[]) {
					for (const hash of hashes) {
						const artifact = image.imageArtifactsByHash.get(hash);
						if (artifact) {
							yield* repository.persistClientArtifact(artifact);
						} else {
							const stored = yield* repository.loadClientArtifact(hash);
							if ("format" in stored && !isCurrentServerArtifact(stored)) {
								return yield* new ClientArtifactOutdated({ hash });
							}
						}
					}
					return yield* Effect.void;
				}),
			};
		}),
	},
) {
	static readonly layer = Layer.effect(this, this.make);
}
