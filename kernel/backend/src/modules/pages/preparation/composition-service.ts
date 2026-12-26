import { sha256Hex } from "@ryot-io/ts-utils/crypto";
import { jsonValueEquals, stableStringify } from "@ryot-io/ts-utils/json";
import { Context, Effect, Layer } from "effect";

import { ImageClientArtifacts } from "#modules/pages/bundles/image-artifacts";
import { ClientArtifactStore } from "#modules/pages/bundles/store";

import { clientPageArtifactHashes, composeClientPage } from "./composition";
import type { ResolvedClientPageGraph } from "./graph";
import { makePagesRepository } from "./repository";

export const makeClientPageComposition = <R>(
	makeRepository: Effect.Effect<Effect.Success<typeof makePagesRepository>, never, R>,
) =>
	Effect.gen(function* () {
		const repository = yield* makeRepository;
		const store = yield* ClientArtifactStore;
		const image = yield* ImageClientArtifacts;
		const find = Effect.fn("ClientPageComposition.find")(function* (
			graph: ResolvedClientPageGraph,
		) {
			const composition = yield* repository.findComposition(graph.compositionKey);
			if (composition && !jsonValueEquals(composition.identity, graph.identity)) {
				return yield* Effect.die(new Error("Client page composition key identity collision"));
			}
			return composition;
		});
		const getOrMaterialize = Effect.fn("ClientPageComposition.getOrMaterialize")(function* (
			graph: ResolvedClientPageGraph,
			runtimeEntries: Readonly<Record<string, string>> = image.runtime.entries,
		) {
			const existing = yield* find(graph);
			if (existing) {
				return existing;
			}
			const hashes = clientPageArtifactHashes(graph.identity);
			const descriptions = new Map<
				string,
				NonNullable<Effect.Success<ReturnType<typeof store.describe>>>
			>();
			for (const hash of hashes) {
				const description = yield* store.describe(hash);
				if (!description) {
					return yield* Effect.die(new Error(`Client artifact is missing: ${hash}`));
				}
				descriptions.set(hash, description);
			}
			const manifest = yield* Effect.sync(() =>
				composeClientPage({ runtimeEntries, artifacts: descriptions, identity: graph.identity }),
			);
			const compositionHash = sha256Hex(stableStringify(manifest));
			yield* repository.createComposition({
				manifest,
				compositionHash,
				identity: graph.identity,
				compositionKey: graph.compositionKey,
			});
			const stored = yield* find(graph);
			if (
				!stored ||
				stored.compositionHash !== compositionHash ||
				!jsonValueEquals(stored.manifest, manifest)
			) {
				return yield* Effect.die(new Error("Conflicting immutable client page composition"));
			}
			return stored;
		});
		return { find, getOrMaterialize };
	});

export class ClientPageCompositionService extends Context.Service<ClientPageCompositionService>()(
	"@ryot-io/kernel-backend/modules/pages/preparation/composition-service/ClientPageCompositionService",
	{ make: makeClientPageComposition(makePagesRepository) },
) {
	static readonly layer = Layer.effect(this, this.make);
}
