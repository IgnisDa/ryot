import { expect } from "bun:test";

import type { ClientPageCompositionIdentity } from "@ryot-app/contract/modules/pages/schemas";
import { assert } from "@ryot-app/testing/assert";
import { partialFake } from "@ryot-app/testing/fakes";
import { testTimeout } from "@ryot-app/testing/test-timeout";
import { sha256Hex } from "@ryot-app/ts-utils/crypto";
import { stableStringify } from "@ryot-app/ts-utils/json";
import { layer } from "@voila.dev/effect-bun-test";
import { Context, Effect, Exit, Layer, Ref } from "effect";

import { ImageClientArtifacts } from "#modules/pages/bundles/image-artifacts";
import { ClientArtifactStore } from "#modules/pages/bundles/store";

import type { composeClientPage } from "./composition";
import { ClientPageCompositionService } from "./composition-service";
import { descriptions, identity } from "./fixtures.test-support";
import { PagesRepository } from "./repository";

const createdAt = new Date(0);

const graphIdentity = identity();
const graph = {
	identity: graphIdentity,
	compositionKey: sha256Hex(stableStringify(graphIdentity)),
};
const files = descriptions();

type CompositionRow = {
	createdAt: Date;
	compositionKey: string;
	compositionHash: string;
	identity: ClientPageCompositionIdentity;
	manifest: ReturnType<typeof composeClientPage>;
};

class DescribedArtifacts extends Context.Service<
	DescribedArtifacts,
	{ readonly hashes: Effect.Effect<ReadonlyArray<string>> }
>()(
	"@ryot-app/kernel-backend/modules/pages/preparation/composition-service.test/DescribedArtifacts",
) {}

class FakeCompositionRepository extends Context.Service<
	FakeCompositionRepository,
	{
		readonly writes: Effect.Effect<ReadonlyArray<string>>;
		readonly replaceRow: (row: CompositionRow) => Effect.Effect<void>;
	}
>()(
	"@ryot-app/kernel-backend/modules/pages/preparation/composition-service.test/FakeCompositionRepository",
) {}

const fakeRepositoryLayer = Layer.effectContext(
	Effect.gen(function* () {
		const row = yield* Ref.make<null | CompositionRow>(null);
		const writes = yield* Ref.make<ReadonlyArray<string>>([]);
		return Context.make(
			PagesRepository,
			PagesRepository.of(
				partialFake<PagesRepository["Service"]>({
					findComposition: () => Ref.get(row),
					createComposition: (input: Omit<CompositionRow, "createdAt">) =>
						Ref.update(writes, (all) => [...all, input.compositionKey]).pipe(
							Effect.andThen(Ref.set(row, { ...input, createdAt })),
							Effect.as(input.compositionKey),
						),
				}),
			),
		).pipe(
			Context.add(FakeCompositionRepository, {
				writes: Ref.get(writes),
				replaceRow: (next) => Ref.set(row, next),
			}),
		);
	}),
);

const compositionLayer = ClientPageCompositionService.layer.pipe(
	Layer.provideMerge(
		Layer.mergeAll(
			Layer.succeed(
				ImageClientArtifacts,
				ImageClientArtifacts.of(
					partialFake<ImageClientArtifacts["Service"]>({
						runtime: { entries: { sdk: "runtime.js", bootstrap: "bootstrap.js" } },
					}),
				),
			),
			Layer.effectContext(
				Effect.gen(function* () {
					const hashes = yield* Ref.make<ReadonlyArray<string>>([]);
					return Context.make(
						ClientArtifactStore,
						ClientArtifactStore.of({
							isPublic: () => true,
							retain: () => Effect.die("unused"),
							findFile: () => Effect.succeed(null),
							exists: (hash) => Effect.succeed(files.has(hash)),
							describe: (hash) => {
								const description = files.get(hash);
								return Ref.update(hashes, (all) => [...all, hash]).pipe(
									Effect.as(
										description
											? {
													...description,
													hash,
													format: 1,
													imports: [],
													apiVersion: 1,
													packageId: null,
													bridgeVersion: 1,
													compilerVersion: 1,
													clientDeclarationHash: null,
												}
											: null,
									),
								);
							},
						}),
					).pipe(Context.add(DescribedArtifacts, { hashes: Ref.get(hashes) }));
				}),
			),
			fakeRepositoryLayer,
		),
	),
);

layer(compositionLayer)((test) => {
	test.effect(
		"persists only an immutable composition manifest and detects key conflicts",
		() =>
			Effect.gen(function* () {
				const repository = yield* FakeCompositionRepository;
				const described = yield* DescribedArtifacts;
				const compositions = yield* ClientPageCompositionService;
				const stored = yield* compositions.getOrMaterialize(graph);
				expect(yield* repository.writes).toEqual([graph.compositionKey]);
				expect(stored.identity).toEqual(graph.identity);
				assert(stored.identity.application === "page");
				expect(stored.manifest.descriptor).toMatchObject({
					application: "page",
					entry: stored.identity.entry,
				});
				expect(stored.compositionHash).toBe(sha256Hex(stableStringify(stored.manifest)));
				expect(stored.manifest.imports["sdk"]).toEqual({
					file: "runtime.js",
					artifactHash: "a".repeat(64),
				});
				expect(Object.keys(stored.manifest).sort()).toEqual([
					"bootstrap",
					"descriptor",
					"identity",
					"imports",
				]);
				yield* compositions.getOrMaterialize(graph);
				expect(yield* repository.writes).toEqual([graph.compositionKey]);
				expect(yield* described.hashes).toEqual(["a".repeat(64), "b".repeat(64), "c".repeat(64)]);
				yield* repository.replaceRow({ ...stored, compositionHash: "changed" });
				expect((yield* compositions.getOrMaterialize(graph)).compositionHash).toBe("changed");
				yield* repository.replaceRow({
					...stored,
					identity: { ...stored.identity, name: "Other" },
				});
				expect(Exit.isFailure(yield* Effect.exit(compositions.getOrMaterialize(graph)))).toBe(true);
			}),
		testTimeout,
	);
});

layer(compositionLayer)("captured runtime entries", (test) => {
	test.effect("materializes captured entry bindings independently of the current image", () =>
		Effect.gen(function* () {
			const service = yield* ClientPageCompositionService;
			const composition = yield* service.getOrMaterialize(graph, {
				sdk: "bootstrap.js",
				bootstrap: "runtime.js",
			});
			expect(composition.manifest.bootstrap.file).toBe("runtime.js");
			expect(composition.manifest.imports["sdk"]?.file).toBe("bootstrap.js");
		}),
	);
});
